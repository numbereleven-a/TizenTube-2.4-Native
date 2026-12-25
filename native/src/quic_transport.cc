#include "quic_transport.h"
#include "net_utils.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <utility>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>

#include "ppapi/c/pp_completion_callback.h"
#include "ppapi/c/pp_errors.h"
#include "ppapi/c/pp_var.h"
#include "ppapi/c/ppb_core.h"
#include "ppapi/c/ppb_net_address.h"
#include "ppapi/c/ppb_udp_socket.h"
#include "ppapi/cpp/core.h"
#include "ppapi/cpp/host_resolver.h"
#include "ppapi/cpp/module.h"
#include "ppapi/cpp/var_array_buffer.h"
#include "ppapi/utility/completion_callback_factory.h"
#include "zlib.h"

extern "C" {
#include "picotls.h"
#include "ptls_mbedtls.h"
#include "picoquic.h"
#include "picoquic_internal.h"
#include "h3zero.h"
#include "h3zero_common.h"
ptls_mbedtls_verify_certificate_t* ptls_mbedssl_init_verify_certificate_complete(
    mbedtls_x509_crt* trust_ca, mbedtls_x509_crl* trust_crl,
    int (*f_vrfy)(void*, mbedtls_x509_crt*, int, uint32_t*), void* p_vrfy);
}

namespace {

const size_t kMaxHeaderBytes = 65536;
const size_t kMaxRequestBodyBytes = 8 * 1024 * 1024;
const uint64_t kMaxResponseBytes = 64ULL * 1024 * 1024;
const double kIdlePoolSeconds = 20.0;
const double kStreamTimeoutSeconds = 120.0;
const size_t kMaxPooledConns = 8;

struct QpackStaticEntry {
    const char* name;
    const char* value;
};

// Complete RFC 9204 Appendix A static table (99 entries).
const QpackStaticEntry kQpackStatic[99] = {
    {":authority", ""},
    {":path", "/"},
    {"age", "0"},
    {"content-disposition", ""},
    {"content-length", "0"},
    {"cookie", ""},
    {"date", ""},
    {"etag", ""},
    {"if-modified-since", ""},
    {"if-none-match", ""},
    {"last-modified", ""},
    {"link", ""},
    {"location", ""},
    {"referer", ""},
    {"set-cookie", ""},
    {":method", "CONNECT"},
    {":method", "DELETE"},
    {":method", "GET"},
    {":method", "HEAD"},
    {":method", "OPTIONS"},
    {":method", "POST"},
    {":method", "PUT"},
    {":scheme", "http"},
    {":scheme", "https"},
    {":status", "103"},
    {":status", "200"},
    {":status", "304"},
    {":status", "404"},
    {":status", "503"},
    {"accept", "*/*"},
    {"accept", "application/dns-message"},
    {"accept-encoding", "gzip, deflate, br"},
    {"accept-ranges", "bytes"},
    {"access-control-allow-headers", "cache-control"},
    {"access-control-allow-headers", "content-type"},
    {"access-control-allow-origin", "*"},
    {"cache-control", "max-age=0"},
    {"cache-control", "max-age=2592000"},
    {"cache-control", "max-age=604800"},
    {"cache-control", "no-cache"},
    {"cache-control", "no-store"},
    {"cache-control", "public, max-age=31536000"},
    {"content-encoding", "br"},
    {"content-encoding", "gzip"},
    {"content-type", "application/dns-message"},
    {"content-type", "application/javascript"},
    {"content-type", "application/json"},
    {"content-type", "application/x-www-form-urlencoded"},
    {"content-type", "image/gif"},
    {"content-type", "image/jpeg"},
    {"content-type", "image/png"},
    {"content-type", "text/css"},
    {"content-type", "text/html; charset=utf-8"},
    {"content-type", "text/plain"},
    {"content-type", "text/plain;charset=utf-8"},
    {"range", "bytes=0-"},
    {"strict-transport-security", "max-age=31536000"},
    {"strict-transport-security", "max-age=31536000; includesubdomains"},
    {"strict-transport-security", "max-age=31536000; includesubdomains; preload"},
    {"vary", "accept-encoding"},
    {"vary", "origin"},
    {"x-content-type-options", "nosniff"},
    {"x-xss-protection", "1; mode=block"},
    {":status", "100"},
    {":status", "204"},
    {":status", "206"},
    {":status", "302"},
    {":status", "400"},
    {":status", "403"},
    {":status", "421"},
    {":status", "425"},
    {":status", "500"},
    {"accept-language", ""},
    {"access-control-allow-credentials", "FALSE"},
    {"access-control-allow-credentials", "TRUE"},
    {"access-control-allow-headers", "*"},
    {"access-control-allow-methods", "get"},
    {"access-control-allow-methods", "get, post, options"},
    {"access-control-allow-methods", "options"},
    {"access-control-expose-headers", "content-length"},
    {"access-control-request-headers", "content-type"},
    {"access-control-request-method", "get"},
    {"access-control-request-method", "post"},
    {"alt-svc", "clear"},
    {"authorization", ""},
    {"content-security-policy", "script-src 'none'; object-src 'none'; base-uri 'none'"},
    {"early-data", "1"},
    {"expect-ct", ""},
    {"forwarded", ""},
    {"if-range", ""},
    {"origin", ""},
    {"purpose", "prefetch"},
    {"server", ""},
    {"timing-allow-origin", "*"},
    {"upgrade-insecure-requests", "1"},
    {"user-agent", ""},
    {"x-forwarded-for", ""},
    {"x-frame-options", "deny"},
    {"x-frame-options", "sameorigin"}
};

inline void AppendQuicVarint(std::vector<uint8_t>* out, uint64_t val) {
    uint8_t buf[8];
    size_t n = picoquic_varint_encode(buf, sizeof(buf), val);
    out->insert(out->end(), buf, buf + n);
}

inline uint64_t DecodeQuicVarintExact(const uint8_t* b, size_t n) {
    uint64_t v = b[0] & 0x3Fu;
    for (size_t i = 1; i < n; ++i) v = (v << 8) | b[i];
    return v;
}

inline void AppendQpackPrefixedInt(std::vector<uint8_t>* out, uint8_t prefix_bits, uint8_t mask, uint64_t val) {
    if (val < mask) {
        out->push_back(static_cast<uint8_t>(prefix_bits | val));
        return;
    }
    out->push_back(static_cast<uint8_t>(prefix_bits | mask));
    val -= mask;
    while (val >= 0x80) {
        out->push_back(static_cast<uint8_t>(0x80 | (val & 0x7F)));
        val >>= 7;
    }
    out->push_back(static_cast<uint8_t>(val));
}

inline void AppendQpackString(std::vector<uint8_t>* out, const std::string& s) {
    AppendQpackPrefixedInt(out, 0x00, 0x7F, s.size());
    out->insert(out->end(), s.begin(), s.end());
}

inline void AppendQpackStaticNameLiteral(std::vector<uint8_t>* out, uint64_t static_idx, const std::string& val, bool never_index = false) {
    // 0 1 N T(1) NameIndex(4+)
    uint8_t prefix = static_cast<uint8_t>(0x50 | (never_index ? 0x20 : 0x00));
    AppendQpackPrefixedInt(out, prefix, 0x0F, static_idx);
    AppendQpackString(out, val);
}

inline void AppendQpackLiteralHeader(std::vector<uint8_t>* out, const std::string& lower_name, const std::string& val, bool never_index = false) {
    // 0 0 1 N H(0) NameLen(3+)
    uint8_t prefix = static_cast<uint8_t>(0x20 | (never_index ? 0x10 : 0x00));
    AppendQpackPrefixedInt(out, prefix, 0x07, lower_name.size());
    out->insert(out->end(), lower_name.begin(), lower_name.end());
    AppendQpackString(out, val);
}

const uint8_t* ReadQpackPrefixedInt(const uint8_t* p, const uint8_t* end, uint8_t mask, uint64_t* out) {
    if (!p || p >= end) return nullptr;
    uint64_t v = (*p++) & mask;
    if (v == mask) {
        unsigned shift = 0;
        bool complete = false;
        while (p < end && shift < 62) {
            uint8_t b = *p++;
            v += static_cast<uint64_t>(b & 0x7Fu) << shift;
            if ((b & 0x80u) == 0) { complete = true; break; }
            shift += 7;
        }
        if (!complete) return nullptr;
    }
    *out = v;
    return p;
}

bool DecodeQpackString(const uint8_t* data, size_t len, bool huffman, std::string* out) {
    if (!huffman) {
        out->assign(reinterpret_cast<const char*>(data), len);
        return true;
    }
    if (len == 0) {
        out->clear();
        return true;
    }
    // Max Huffman expansion is < 1.6x (5-bit shortest code -> 8-bit byte).
    size_t cap = len * 2 + 16;
    if (cap > kMaxHeaderBytes * 2) return false;
    std::vector<uint8_t> buf(cap);
    size_t decoded = 0;
    if (hzero_qpack_huffman_decode(const_cast<uint8_t*>(data), const_cast<uint8_t*>(data + len),
                                   buf.data(), buf.size(), &decoded) != 0) {
        return false;
    }
    out->assign(reinterpret_cast<const char*>(buf.data()), decoded);
    return true;
}

bool ParseQpackHeaderBlock(const uint8_t* buf, size_t len, int* out_status,
                           std::vector<std::pair<std::string, std::string>>* out_fields) {
    const uint8_t* p = buf;
    const uint8_t* end = buf + len;
    uint64_t ric = 0, delta_base = 0;
    p = ReadQpackPrefixedInt(p, end, 0xFF, &ric);
    if (!p || ric != 0) return false;
    p = ReadQpackPrefixedInt(p, end, 0x7F, &delta_base);
    if (!p) return false;

    *out_status = 0;
    out_fields->clear();

    while (p < end) {
        uint8_t b = *p;
        std::string name, value;
        if ((b & 0x80u) != 0) {
            // Indexed Field Line: 1 T Index(6+)
            bool is_static = (b & 0x40u) != 0;
            uint64_t idx = 0;
            p = ReadQpackPrefixedInt(p, end, 0x3F, &idx);
            if (!p || !is_static || idx >= 99) return false;
            name = kQpackStatic[idx].name;
            value = kQpackStatic[idx].value;
        } else if ((b & 0xC0u) == 0x40u) {
            // Literal Field Line With Name Reference: 0 1 N T NameIdx(4+)
            bool is_static = (b & 0x10u) != 0;
            uint64_t idx = 0;
            p = ReadQpackPrefixedInt(p, end, 0x0F, &idx);
            if (!p || p >= end || !is_static || idx >= 99) return false;
            bool vhuff = (*p & 0x80u) != 0;
            uint64_t vlen = 0;
            p = ReadQpackPrefixedInt(p, end, 0x7F, &vlen);
            if (!p || vlen > static_cast<uint64_t>(end - p)) return false;
            name = kQpackStatic[idx].name;
            if (!DecodeQpackString(p, static_cast<size_t>(vlen), vhuff, &value)) return false;
            p += vlen;
        } else if ((b & 0xE0u) == 0x20u) {
            // Literal Field Line With Literal Name: 0 0 1 N H NameLen(3+)
            bool nhuff = (b & 0x08u) != 0;
            uint64_t nlen = 0;
            p = ReadQpackPrefixedInt(p, end, 0x07, &nlen);
            if (!p || nlen > static_cast<uint64_t>(end - p)) return false;
            if (!DecodeQpackString(p, static_cast<size_t>(nlen), nhuff, &name)) return false;
            p += nlen;
            if (p >= end) return false;
            bool vhuff = (*p & 0x80u) != 0;
            uint64_t vlen = 0;
            p = ReadQpackPrefixedInt(p, end, 0x7F, &vlen);
            if (!p || vlen > static_cast<uint64_t>(end - p)) return false;
            if (!DecodeQpackString(p, static_cast<size_t>(vlen), vhuff, &value)) return false;
            p += vlen;
        } else {
            // Dynamic table post-base representations are impossible when table capacity is 0.
            return false;
        }

        if (name == ":status") {
            uint64_t st = 0;
            if (!net_util::Number(value, 10, &st) || st < 100 || st > 599) return false;
            *out_status = static_cast<int>(st);
        } else if (!name.empty() && name[0] != ':') {
            out_fields->push_back(std::make_pair(net_util::Lower(name), net_util::Trim(value)));
        }
    }
    return *out_status >= 100 && *out_status <= 599;
}

void FreeVerifierKeepRoots(ptls_verify_certificate_t* v) {
    if (!v) return;
    ptls_mbedtls_verify_certificate_t* mv = reinterpret_cast<ptls_mbedtls_verify_certificate_t*>(v);
    mv->trust_ca = nullptr;
    mv->trust_crl = nullptr;
    free(mv);
}

const PPB_Core_1_0* GetCore() {
    return static_cast<const PPB_Core_1_0*>(pp::Module::Get()->GetBrowserInterface(PPB_CORE_INTERFACE_1_0));
}
const PPB_UDPSocket_1_0* GetUdp() {
    return static_cast<const PPB_UDPSocket_1_0*>(pp::Module::Get()->GetBrowserInterface(PPB_UDPSOCKET_INTERFACE_1_0));
}
const PPB_NetAddress_1_0* GetNetAddr() {
    return static_cast<const PPB_NetAddress_1_0*>(pp::Module::Get()->GetBrowserInterface(PPB_NETADDRESS_INTERFACE_1_0));
}

PP_Resource MakePepperIPv4(PP_Instance inst, const uint8_t ip[4], uint16_t port_host) {
    const PPB_NetAddress_1_0* addr_if = GetNetAddr();
    if (!addr_if) return 0;
    PP_NetAddress_IPv4 v4{};
    v4.port = htons(port_host);
    memcpy(v4.addr, ip, 4);
    return addr_if->CreateFromIPv4Address(inst, &v4);
}

void OnSetOptNoop(void*, int32_t) {}

}  // namespace

struct QuicStream {
    int id = 0;
    int port = 443;
    std::string host, method, path, mode;
    std::string track = "unknown", endpoint = "other";
    int trace_id = 0, itag = 0;
    bool media = false, diagnostics = false, text = false, utf8_error = false;
    QuicRoute route = QuicRoute::Only;
    bool safe_read = false;
    bool reused_conn = false;
    pp::VarDictionary original_message;
    std::vector<uint8_t> wire_request;
    size_t sent_bytes = 0;

    bool assigned = false;
    uint64_t quic_stream_id = 0;
    bool done = false;
    bool headers_done = false;
    bool has_length = false;
    uint64_t remaining = 0;
    uint64_t received = 0;
    bool gzip = false, gzip_done = false;
    z_stream inflater{};
    std::vector<char> output;
    double started = 0;
    double net_started = 0;

    // Streaming RFC 9114 HTTP/3 frame parser state
    int h3_state = 0;  // 0=type varint, 1=len varint, 2=payload
    uint8_t vbuf[8] = {};
    size_t vpos = 0, vneed = 0;
    uint64_t frame_type = 0, frame_rem = 0;
    std::vector<uint8_t> hdr_buf;

    QuicStream() { memset(&inflater, 0, sizeof(inflater)); }
    ~QuicStream() { if (gzip) inflateEnd(&inflater); }

    bool HasFallbackDeadline() const {
        return route == QuicRoute::TryFirst && safe_read && !headers_done && !reused_conn;
    }

    double Deadline() const {
        if (HasFallbackDeadline() && net_started > 0.0) {
            return net_started + net_util::FallbackDelayMs(id) / 1000.0;
        }
        return started + kStreamTimeoutSeconds;
    }

    bool BuildFromMessage(const pp::VarDictionary& m, QuicRoute request_route) {
        original_message = m;
        route = request_route;
        id = m.Get("id").AsInt();
        port = m.Get("port").AsInt();
        host = m.Get("host").is_string() ? m.Get("host").AsString() : "";
        method = m.Get("method").is_string() ? m.Get("method").AsString() : "";
        safe_read = net_util::IsSafeRead(method, host, m);
        path = m.Get("path").is_string() ? m.Get("path").AsString() : "";
        mode = m.Get("mode").is_string() ? m.Get("mode").AsString() : "auto";
        diagnostics = m.Get("diagnostics").is_bool() && m.Get("diagnostics").AsBool();
        text = m.Get("text").is_bool() && m.Get("text").AsBool();
        trace_id = m.Get("rid").is_int() ? m.Get("rid").AsInt() : 0;
        itag = m.Get("itag").is_int() ? m.Get("itag").AsInt() : 0;
        track = m.Get("kind").is_string() ? m.Get("kind").AsString() : "unknown";
        endpoint = m.Get("endpoint").is_string() ? m.Get("endpoint").AsString() : "other";
        media = host == "googlevideo.com" ||
                (host.size() > 16 && host.compare(host.size() - 16, 16, ".googlevideo.com") == 0);
        started = pp::Module::Get()->core()->GetTimeTicks();

        if (host.empty() ||
            host.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-") != std::string::npos ||
            port < 1 || port > 65535 || path.empty() || path[0] != '/' ||
            path.find_first_of("\r\n ") != std::string::npos ||
            method.empty() || method.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZ") != std::string::npos) {
            return false;
        }

        std::string headers = m.Get("headers").is_string() ? m.Get("headers").AsString() : "";
        std::vector<std::pair<std::string, std::string>> safe_headers;
        size_t at = 0;
        while (at < headers.size()) {
            size_t end = headers.find("\r\n", at), colon = headers.find(':', at);
            if (end == std::string::npos || colon == std::string::npos || colon >= end) return false;
            std::string name = headers.substr(at, colon - at);
            std::string value = net_util::Trim(headers.substr(colon + 1, end - colon - 1));
            if (name.empty() ||
                name.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&'*+-.^_`|~") != std::string::npos ||
                value.find_first_of("\r\n") != std::string::npos) {
                return false;
            }
            std::string lower = net_util::Lower(name);
            if (lower != "host" && lower != "connection" && lower != "keep-alive" &&
                lower != "proxy-connection" && lower != "upgrade" &&
                lower != "content-length" && lower != "transfer-encoding" &&
                lower != "accept-encoding" && lower != "expect") {
                safe_headers.push_back(std::make_pair(lower, value));
            }
            at = end + 2;
        }

        pp::Var body = m.Get("body");
        uint32_t body_len = body.is_array_buffer() ? pp::VarArrayBuffer(body).ByteLength() : 0;
        if (body_len > kMaxRequestBodyBytes || headers.size() > kMaxHeaderBytes) return false;

        // Build RFC 9204 QPACK header block (Required Insert Count = 0, Delta Base = 0)
        std::vector<uint8_t> hdr_block;
        hdr_block.reserve(path.size() + headers.size() + 128);
        hdr_block.push_back(0x00);
        hdr_block.push_back(0x00);

        if (method == "GET") hdr_block.push_back(static_cast<uint8_t>(0xC0 | 17));
        else if (method == "POST") hdr_block.push_back(static_cast<uint8_t>(0xC0 | 20));
        else if (method == "HEAD") hdr_block.push_back(static_cast<uint8_t>(0xC0 | 18));
        else if (method == "PUT") hdr_block.push_back(static_cast<uint8_t>(0xC0 | 21));
        else if (method == "DELETE") hdr_block.push_back(static_cast<uint8_t>(0xC0 | 16));
        else AppendQpackStaticNameLiteral(&hdr_block, 17, method);

        hdr_block.push_back(static_cast<uint8_t>(0xC0 | 23));  // :scheme = https
        std::string authority = port == 443 ? host : (host + ":" + net_util::Decimal(port));
        AppendQpackStaticNameLiteral(&hdr_block, 0, authority);
        AppendQpackStaticNameLiteral(&hdr_block, 1, path);
        AppendQpackLiteralHeader(&hdr_block, "accept-encoding", "gzip");
        if (body_len > 0 || method == "POST" || method == "PUT" || method == "PATCH") {
            AppendQpackLiteralHeader(&hdr_block, "content-length", net_util::Decimal(body_len));
        }
        for (const auto& kv : safe_headers) {
            bool sensitive = (kv.first == "authorization" || kv.first == "cookie");
            AppendQpackLiteralHeader(&hdr_block, kv.first, kv.second, sensitive);
        }

        // Wrap in HTTP/3 HEADERS frame (0x01) + optional DATA frame (0x00)
        wire_request.clear();
        wire_request.reserve(hdr_block.size() + body_len + 24);
        AppendQuicVarint(&wire_request, 0x01);
        AppendQuicVarint(&wire_request, hdr_block.size());
        wire_request.insert(wire_request.end(), hdr_block.begin(), hdr_block.end());
        if (body_len > 0) {
            AppendQuicVarint(&wire_request, 0x00);
            AppendQuicVarint(&wire_request, body_len);
            pp::VarArrayBuffer buf(body);
            const uint8_t* ptr = static_cast<const uint8_t*>(buf.Map());
            wire_request.insert(wire_request.end(), ptr, ptr + body_len);
            buf.Unmap();
        }
        return true;
    }

    pp::VarDictionary Diagnostics(const std::string& phase_name) const {
        pp::VarDictionary m;
        m.Set("id", id);
        m.Set("rid", trace_id);
        m.Set("kind", track);
        m.Set("endpoint", endpoint);
        m.Set("itag", itag);
        m.Set("host", host);
        m.Set("method", method);
        m.Set("mode", "quic");
        m.Set("connectionReused", reused_conn);
        m.Set("received", static_cast<double>(received));
        m.Set("remaining", static_cast<double>(remaining));
        m.Set("headers", headers_done);
        m.Set("phase", phase_name);
        return m;
    }
};

class QuicConnection {
public:
    QuicConnection(QuicManager* manager, const std::string& host, int port, const std::string& pool_key)
        : manager_(manager), host_(host), port_(port), pool_key_(pool_key),
          dns_key_(net_util::Lower(host) + ":" + net_util::Decimal(port)),
          callbacks_(this) {
        last_activity_ = pp::Module::Get()->core()->GetTimeTicks();
    }

    ~QuicConnection() {
        CloseHandles();
        if (pp_peer_addr_) { GetCore()->ReleaseResource(pp_peer_addr_); pp_peer_addr_ = 0; }
        if (rx_addr_) { GetCore()->ReleaseResource(rx_addr_); rx_addr_ = 0; }
        if (tx_to_addr_) { GetCore()->ReleaseResource(tx_to_addr_); tx_to_addr_ = 0; }
        if (quic_) {
            picoquic_free(quic_);
            quic_ = nullptr;
            cnx_ = nullptr;
        }
    }

    void AddRef() { ++refcount_; }
    void Release() {
        if (--refcount_ <= 0) delete this;
    }

    const std::string& pool_key() const { return pool_key_; }
    bool active() const { return active_ && !closed_; }
    bool draining() const { return draining_; }
    bool handshake_done() const { return handshake_done_; }
    bool has_streams() const { return !pending_streams_.empty() || !active_streams_.empty(); }
    double last_activity() const { return last_activity_; }
    size_t stream_count() const { return pending_streams_.size() + active_streams_.size(); }

    bool IsReusable(double now) const {
        if (!active_ || closed_ || draining_) return false;
        if (handshake_done_) {
            if (!cnx_ || picoquic_get_cnx_state(cnx_) >= picoquic_state_disconnecting) return false;
            if (!has_streams() && now - last_activity_ > kIdlePoolSeconds) return false;
        }
        return true;
    }

    void Start() {
        if (!active_ || closed_) return;
        last_activity_ = pp::Module::Get()->core()->GetTimeTicks();
        if (manager_->host()->QuicAddresses(dns_key_, &addresses_, &address_index_)) {
            BeginUdpBind();
            return;
        }
        resolver_ = pp::HostResolver(manager_->host()->QuicInstance());
        PP_HostResolver_Hint hint = { PP_NETADDRESS_FAMILY_IPV4, 0 };
        auto cb = callbacks_.NewOptionalCallback(&QuicConnection::OnResolveDone);
        int32_t rc = resolver_.Resolve(host_.c_str(), port_, hint, cb);
        if (rc != PP_OK_COMPLETIONPENDING) {
            pp::Module::Get()->core()->CallOnMainThread(0, cb, rc);
        }
    }

    void AttachStream(std::shared_ptr<QuicStream> stream) {
        last_activity_ = pp::Module::Get()->core()->GetTimeTicks();
        if (handshake_done_ && cnx_ && !closed_) {
            stream->reused_conn = true;
            OpenStreamOnConnection(stream);
            PumpSend();
            ScheduleWake();
        } else {
            stream->reused_conn = false;
            pending_streams_.push_back(stream);
            // Cap DNS / UDP bind / handshake wait for all routes (Only, AfterTcp, mutation POST).
            const double left_total = std::max(0.0, stream->started + kStreamTimeoutSeconds - last_activity_);
            pp::Module::Get()->core()->CallOnMainThread(static_cast<int32_t>(std::ceil(left_total * 1000)),
                callbacks_.NewCallback(&QuicConnection::PendingTimeout, stream->id));
            if (!addresses_.empty()) {
                stream->net_started = last_activity_;
                SchedulePendingFallbackDeadline(stream.get(), last_activity_);
            }
        }
    }

    void SchedulePendingFallbackDeadline(QuicStream* s, double now) {
        if (!s || !s->HasFallbackDeadline() || s->net_started <= 0.0) return;
        const double left = std::max(0.0, s->Deadline() - now);
        pp::Module::Get()->core()->CallOnMainThread(static_cast<int32_t>(std::ceil(left * 1000)),
            callbacks_.NewCallback(&QuicConnection::PendingDeadline, s->id));
    }

    void PendingDeadline(int32_t, int id) {
        if (addresses_.empty()) return;
        FinishPending(id, "timeout");
    }

    void PendingTimeout(int32_t, int id) {
        FinishPending(id, "timeout");
    }

    bool FinishPending(int id, const char* reason) {
        for (auto it = pending_streams_.begin(); it != pending_streams_.end(); ++it) {
            if ((*it)->id == id) {
                std::shared_ptr<QuicStream> s = *it;
                pending_streams_.erase(it);
                FinishStream(s.get(), reason);
                if (!has_streams()) CloseConnection(reason);
                return true;
            }
        }
        return false;
    }

    void AbortStream(int id) {
        if (FinishPending(id, "abort")) return;
        for (auto it = active_streams_.begin(); it != active_streams_.end(); ++it) {
            if (it->second->id == id) {
                uint64_t sid = it->first;
                std::shared_ptr<QuicStream> s = it->second;
                active_streams_.erase(it);
                if (cnx_ && !closed_) {
                    picoquic_reset_stream(cnx_, sid, H3ZERO_REQUEST_CANCELLED);
                    picoquic_stop_sending(cnx_, sid, H3ZERO_REQUEST_CANCELLED);
                    PumpSend();
                    ScheduleWake();
                }
                FinishStream(s.get(), "abort");
                last_activity_ = pp::Module::Get()->core()->GetTimeTicks();
                return;
            }
        }
    }

    void DisableDiagnostics() {
        for (auto& s : pending_streams_) s->diagnostics = false;
        for (auto& kv : active_streams_) kv.second->diagnostics = false;
    }

    const char* Phase(const QuicStream& s) const {
        if (s.headers_done) return "body";
        if (s.sent_bytes) return "headers";
        return pre_send_phase_;
    }

    void CollectDiagnostics(pp::VarArray* active, uint32_t* index) const {
        for (const auto& s : pending_streams_) {
            if (!s->done) active->Set((*index)++, s->Diagnostics(Phase(*s)));
        }
        for (const auto& kv : active_streams_) {
            if (!kv.second->done) active->Set((*index)++, kv.second->Diagnostics(Phase(*kv.second)));
        }
    }

    void CloseConnection(const std::string& reason) {
        if (closed_) return;
        if (cnx_ && reason.empty()) {
            picoquic_close(cnx_, 0);
            PumpSend();
            if (closed_) return;  // A synchronous UDP send failure already closed it.
        }
        closed_ = true;
        active_ = false;
        ++wake_gen_;
        ++hs_gen_;
        manager_->DetachConnection(this);
        CloseHandles();

        // Move streams out before firing callbacks so re-entrancy cannot mutate maps.
        std::vector<std::shared_ptr<QuicStream>> failed;
        for (auto& s : pending_streams_) failed.push_back(s);
        pending_streams_.clear();
        for (auto& kv : active_streams_) failed.push_back(kv.second);
        active_streams_.clear();

        const std::string err = reason.empty() ? "QUIC connection closed" : reason;
        for (auto& s : failed) {
            FinishStream(s.get(), err);
        }
        ScheduleDeferredDestroy();
    }

    void ShutdownImmediate() {
        closed_ = true;
        active_ = false;
        manager_ = nullptr;  // A queued destroy callback can outlive the manager.
        ++wake_gen_;
        ++hs_gen_;
        CloseHandles();
        pending_streams_.clear();
        active_streams_.clear();
    }

    void Drain() {
        if (draining_) return;
        draining_ = true;
        manager_->DetachConnection(this);
    }

private:
    struct WakeCtx { QuicConnection* conn; uint32_t gen; };

    void CloseHandles() {
        callbacks_.CancelAll();
        resolver_ = pp::HostResolver();
        if (udp_sock_) {
            GetUdp()->Close(udp_sock_);
            GetCore()->ReleaseResource(udp_sock_);
            udp_sock_ = 0;
        }
    }

    void ScheduleDeferredDestroy() {
        if (destroy_scheduled_ || manager_->shutting_down()) return;
        destroy_scheduled_ = true;
        AddRef();
        GetCore()->CallOnMainThread(0, PP_MakeCompletionCallback(OnDeferredDestroy, this), 0);
    }

    static void OnDeferredDestroy(void* user_data, int32_t) {
        QuicConnection* self = static_cast<QuicConnection*>(user_data);
        if (self->manager_) {
            self->manager_->ReleaseLiveConnection(self);
        }
        self->Release();
    }

    void OnResolveDone(int32_t code) {
        if (!active_ || closed_) return;
        if (code != PP_OK) {
            CloseConnection("DNS: " + net_util::Decimal(code));
            return;
        }
        const uint32_t count = std::min<uint32_t>(resolver_.GetNetAddressCount(), 16);
        if (!count) {
            CloseConnection("DNS: no IPv4 address");
            return;
        }
        std::vector<pp::NetAddress> list;
        list.reserve(count);
        for (uint32_t i = 0; i < count; ++i) list.push_back(resolver_.GetNetAddress(i));
        resolver_ = pp::HostResolver();
        manager_->host()->QuicRememberAddresses(dns_key_, list);
        addresses_ = std::move(list);
        address_index_ = 0;
        BeginUdpBind();
    }

    bool SelectPeerAddress(size_t idx) {
        if (idx >= addresses_.size()) return false;
        PP_NetAddress_IPv4 v4{};
        if (!addresses_[idx].DescribeAsIPv4Address(&v4)) return false;
        address_index_ = idx;
        current_address_ = addresses_[idx];
        address_failed_ = false;
        if (idx < 16) tried_mask_ |= static_cast<uint16_t>(1u << idx);
        ++address_tries_;
        memset(&peer_sa_, 0, sizeof(peer_sa_));
        peer_sa_.sin_family = AF_INET;
        peer_sa_.sin_port = htons(static_cast<uint16_t>(port_));
        memcpy(&peer_sa_.sin_addr.s_addr, v4.addr, 4);
        if (pp_peer_addr_) { GetCore()->ReleaseResource(pp_peer_addr_); pp_peer_addr_ = 0; }
        pp_peer_addr_ = MakePepperIPv4(manager_->host()->QuicInstance()->pp_instance(), v4.addr, static_cast<uint16_t>(port_));
        return pp_peer_addr_ != 0;
    }

    size_t MaxAddressTries(bool* has_only_out, bool* has_try_first_out) const {
        bool has_only = false, has_try_first = false;
        for (const auto& s : pending_streams_) {
            if (s->route == QuicRoute::Only) has_only = true;
            else if (s->route == QuicRoute::TryFirst) has_try_first = true;
        }
        if (has_only_out) *has_only_out = has_only;
        if (has_try_first_out) *has_try_first_out = has_try_first;
        return std::min<size_t>(addresses_.size(), has_only ? 4u : 2u);
    }

    void BeginUdpBind() {
        if (!active_ || closed_ || addresses_.empty()) return;
        pre_send_phase_ = "udp-bind";
        const double now = pp::Module::Get()->core()->GetTimeTicks();
        for (auto& s : pending_streams_) {
            if (s->net_started <= 0.0) {
                s->net_started = now;
                SchedulePendingFallbackDeadline(s.get(), now);
            }
        }
        const size_t start_idx = address_index_ % addresses_.size();
        size_t chosen = addresses_.size();
        for (size_t step = 0; step < addresses_.size(); ++step) {
            const size_t cand = (start_idx + step) % addresses_.size();
            PP_NetAddress_IPv4 v4{};
            if (addresses_[cand].DescribeAsIPv4Address(&v4)) { chosen = cand; break; }
        }
        if (chosen >= addresses_.size() || !SelectPeerAddress(chosen)) {
            CloseConnection("QUIC: non-IPv4 address");
            return;
        }

        udp_sock_ = GetUdp()->Create(manager_->host()->QuicInstance()->pp_instance());
        if (!udp_sock_) {
            CloseConnection("UDP: socket create failed");
            return;
        }
        uint8_t any4[4] = {0, 0, 0, 0};
        PP_Resource bind_addr = MakePepperIPv4(manager_->host()->QuicInstance()->pp_instance(), any4, 0);
        AddRef();
        int32_t rc = GetUdp()->Bind(udp_sock_, bind_addr, PP_MakeCompletionCallback(OnUdpBindDone, this));
        GetCore()->ReleaseResource(bind_addr);
        if (rc != PP_OK_COMPLETIONPENDING) {
            GetCore()->CallOnMainThread(0, PP_MakeCompletionCallback(OnUdpBindDone, this), rc);
        }
    }

    static void OnUdpBindDone(void* user_data, int32_t result) {
        QuicConnection* self = static_cast<QuicConnection*>(user_data);
        if (self->active_ && !self->closed_) {
            if (result != PP_OK) {
                self->CloseConnection("UDP bind: " + net_util::Decimal(result));
            } else {
                PP_Resource bound = GetUdp()->GetBoundAddress(self->udp_sock_);
                PP_NetAddress_IPv4 bv4{};
                if (bound) {
                    GetNetAddr()->DescribeAsIPv4Address(bound, &bv4);
                    GetCore()->ReleaseResource(bound);
                }
                memset(&self->local_sa_, 0, sizeof(self->local_sa_));
                self->local_sa_.sin_family = AF_INET;
                self->local_sa_.sin_port = bv4.port;
                memcpy(&self->local_sa_.sin_addr.s_addr, bv4.addr, 4);

                PP_Var buf512 = PP_MakeInt32(512 * 1024);
                GetUdp()->SetOption(self->udp_sock_, PP_UDPSOCKET_OPTION_RECV_BUFFER_SIZE, buf512,
                                    PP_MakeCompletionCallback(OnSetOptNoop, nullptr));
                GetUdp()->SetOption(self->udp_sock_, PP_UDPSOCKET_OPTION_SEND_BUFFER_SIZE, buf512,
                                    PP_MakeCompletionCallback(OnSetOptNoop, nullptr));
                self->StartQuicHandshake();
            }
        }
        self->Release();
    }

    static int VerifyInspectCb(void* data, mbedtls_x509_crt*, int, uint32_t* flags) {
        QuicConnection* self = static_cast<QuicConnection*>(data);
        if (self && flags) {
            self->cert_cb_seen_ = true;
            self->cert_verify_flags_ |= *flags;
        }
        return 0;
    }

    void StartQuicHandshake() {
        if (!active_ || closed_) return;
        pre_send_phase_ = "tls";
        h3_inited_ = false;
        cert_cb_seen_ = false;
        cert_verify_flags_ = 0;
        hs_started_ticks_ = pp::Module::Get()->core()->GetTimeTicks();
        uint64_t now = picoquic_current_time();

        quic_ = picoquic_create(2, nullptr, nullptr, nullptr, "h3",
                                QuicStreamCallback, this,
                                nullptr, nullptr, nullptr,
                                now, nullptr, nullptr, nullptr, 0);
        if (!quic_) {
            CloseConnection("QUIC: init failed");
            return;
        }

        picoquic_set_default_congestion_algorithm_by_name(quic_, "bbr");
        picoquic_set_default_tp_value(quic_, 1, 30000);             // max_idle_timeout 30s
        picoquic_set_default_tp_value(quic_, 4, 32 * 1024 * 1024);  // initial_max_data 32 MiB
        picoquic_set_default_tp_value(quic_, 5, 16 * 1024 * 1024);  // initial_max_stream_data_bidi_local
        picoquic_set_default_tp_value(quic_, 6, 16 * 1024 * 1024);  // initial_max_stream_data_bidi_remote
        picoquic_set_default_tp_value(quic_, 7, 256 * 1024);        // initial_max_stream_data_uni

        ptls_mbedtls_verify_certificate_t* verifier =
            ptls_mbedssl_init_verify_certificate_complete(manager_->host()->QuicRoots(), nullptr, VerifyInspectCb, this);
        if (!verifier) {
            CloseConnection("QUIC: verifier init failed");
            return;
        }
        picoquic_set_verify_certificate_callback(quic_, &verifier->super, FreeVerifierKeepRoots);
        quic_->is_cert_store_not_empty = 1;
        picoquic_set_client_cert_verification_policy(quic_, 1);

        // picoquic_create_client_cnx already invokes picoquic_start_client_cnx internally.
        cnx_ = picoquic_create_client_cnx(quic_, reinterpret_cast<struct sockaddr*>(&peer_sa_),
                                          now, 0x00000001, host_.c_str(), "h3",
                                          QuicStreamCallback, this);
        if (!cnx_) {
            CloseConnection("QUIC: create connection failed");
            return;
        }

        bool has_only = false, has_try_first = false;
        const size_t max_tries = MaxAddressTries(&has_only, &has_try_first);
        int32_t hs_timeout_ms = 5000;
        if (has_try_first) hs_timeout_ms = 2500;
        else if (has_only) hs_timeout_ms = (max_tries <= 1) ? 5000 : ((address_tries_ < max_tries) ? 2500 : 3500);
        else hs_timeout_ms = (max_tries <= 1) ? 5000 : 2500;
        WakeCtx* hctx = new WakeCtx{this, ++hs_gen_};
        AddRef();
        GetCore()->CallOnMainThread(hs_timeout_ms, PP_MakeCompletionCallback(OnHandshakeTimeout, hctx), 0);

        PumpRecv();
        PumpSend();
        ScheduleWake();
    }

    bool TryNextAddress() {
        if (!active_ || closed_ || handshake_done_ || retrying_address_ ||
            cert_verify_flags_ != 0 || pending_streams_.empty() || !udp_sock_) {
            return false;
        }
        if (!current_address_.is_null() && !address_failed_) {
            address_failed_ = true;
            manager_->host()->QuicAdvanceAddress(dns_key_, current_address_);
        }
        bool has_only = false, has_try_first = false;
        const size_t max_tries = MaxAddressTries(&has_only, &has_try_first);
        if (addresses_.size() <= 1 || address_tries_ >= max_tries) return false;
        // If all waiters are TryFirst with an imminent fallback deadline, let them fall back to TCP.
        const double now = pp::Module::Get()->core()->GetTimeTicks();
        bool all_fallback_tight = true;
        for (const auto& s : pending_streams_) {
            if (!s->HasFallbackDeadline() || s->Deadline() - now > 0.5) {
                all_fallback_tight = false;
                break;
            }
        }
        if (all_fallback_tight) return false;

        size_t next_idx = addresses_.size();
        size_t preferred = 0;
        PP_NetAddress_IPv4 v4{};
        if (manager_->host()->QuicCurrentAddressIndex(dns_key_, addresses_, &preferred) &&
            preferred < 16 && !(tried_mask_ & (1u << preferred)) &&
            addresses_[preferred].DescribeAsIPv4Address(&v4)) {
            next_idx = preferred;
        } else {
            for (size_t step = 1; step <= addresses_.size(); ++step) {
                const size_t cand = (address_index_ + step) % addresses_.size();
                if (cand < 16 && !(tried_mask_ & (1u << cand)) &&
                    addresses_[cand].DescribeAsIPv4Address(&v4)) {
                    next_idx = cand;
                    break;
                }
            }
        }
        if (next_idx >= addresses_.size()) return false;

        retrying_address_ = true;
        next_address_index_ = next_idx;
        ++hs_gen_;
        ++wake_gen_;
        wake_due_ = 0;
        AddRef();
        GetCore()->CallOnMainThread(0, PP_MakeCompletionCallback(OnRetryAddress, this), 0);
        return true;
    }

    static void OnRetryAddress(void* user_data, int32_t) {
        QuicConnection* self = static_cast<QuicConnection*>(user_data);
        if (self->active_ && !self->closed_ && self->retrying_address_) {
            if (self->handshake_done_ || self->pending_streams_.empty() || !self->udp_sock_) {
                self->retrying_address_ = false;
            } else {
                picoquic_quic_t* old_quic = self->quic_;
                self->quic_ = nullptr;
                self->cnx_ = nullptr;
                // Keep retrying_address_ set during picoquic_free so close callbacks are ignored.
                if (old_quic) picoquic_free(old_quic);
                self->retrying_address_ = false;
                if (self->SelectPeerAddress(self->next_address_index_)) {
                    self->StartQuicHandshake();
                } else {
                    self->CloseConnection("QUIC: non-IPv4 address");
                }
            }
        }
        self->Release();
    }

    static void OnHandshakeTimeout(void* user_data, int32_t) {
        WakeCtx* ctx = static_cast<WakeCtx*>(user_data);
        QuicConnection* self = ctx->conn;
        uint32_t gen = ctx->gen;
        delete ctx;
        if (self->active_ && !self->closed_ && !self->handshake_done_ && !self->retrying_address_ && gen == self->hs_gen_) {
            if (!self->TryNextAddress()) {
                if (!self->current_address_.is_null() && !self->address_failed_) {
                    self->address_failed_ = true;
                    self->manager_->host()->QuicAdvanceAddress(self->dns_key_, self->current_address_);
                }
                self->CloseConnection("QUIC handshake timeout");
            }
        }
        self->Release();
    }

    void ReportTls(QuicStream* s, bool reused) {
        pp::VarDictionary m;
        m.Set("type", "tls");
        m.Set("id", s->id);
        m.Set("tls", "QUIC/H3");
        m.Set("cipher", "TLS13-QUIC-V1");
        m.Set("verified", cert_cb_seen_ && cert_verify_flags_ == 0);
        m.Set("reused", reused);
        double hs_ms = reused ? 0.0 : (hs_done_ticks_ - hs_started_ticks_) * 1000.0;
        if (hs_ms < 0.0) hs_ms = 0.0;
        m.Set("handshakeMs", hs_ms);
        if (s->diagnostics) m.Set("diagnostic", s->Diagnostics(Phase(*s)));
        manager_->host()->QuicDeliver(m);
    }

    void OpenStreamOnConnection(std::shared_ptr<QuicStream> stream) {
        if (!cnx_ || closed_) {
            FinishStream(stream.get(), "QUIC connection closed");
            return;
        }
        uint64_t sid = picoquic_get_next_local_stream_id(cnx_, 0);
        stream->quic_stream_id = sid;
        stream->assigned = true;
        active_streams_[sid] = stream;

        ReportTls(stream.get(), stream->reused_conn);
        if (stream->done || closed_) {
            EraseStreamIfPresent(sid);
            return;
        }

        int rc = picoquic_add_to_stream(cnx_, sid, stream->wire_request.data(), stream->wire_request.size(), 1);
        if (rc != 0) {
            active_streams_.erase(sid);
            FinishStream(stream.get(), "QUIC stream send failed");
            return;
        }
        stream->sent_bytes = stream->wire_request.size();
        stream->wire_request.clear();
        last_activity_ = pp::Module::Get()->core()->GetTimeTicks();
    }

    static int QuicStreamCallback(picoquic_cnx_t* cnx, uint64_t stream_id,
                                  uint8_t* bytes, size_t length,
                                  picoquic_call_back_event_t event,
                                  void* callback_ctx, void*) {
        QuicConnection* self = static_cast<QuicConnection*>(callback_ctx);
        if (!self || !self->active_ || self->closed_ || self->retrying_address_) return 0;
        self->last_activity_ = pp::Module::Get()->core()->GetTimeTicks();

        switch (event) {
            case picoquic_callback_ready:
                if (!self->handshake_done_) {
                    self->handshake_done_ = true;
                    ++self->hs_gen_;
                    self->hs_done_ticks_ = pp::Module::Get()->core()->GetTimeTicks();
                    if (!self->current_address_.is_null()) {
                        self->manager_->host()->QuicMarkAddressHealthy(self->dns_key_, self->current_address_);
                    }
                    if (!self->h3_inited_) {
                        self->h3_inited_ = true;
                        if (h3zero_protocol_init(cnx) != 0) {
                            self->CloseConnection("HTTP/3 init failed");
                            return 0;
                        }
                    }
                    self->pre_send_phase_ = "send";
                    std::vector<std::shared_ptr<QuicStream>> queued;
                    queued.swap(self->pending_streams_);
                    for (auto& s : queued) {
                        if (self->closed_) break;
                        if (self->hs_done_ticks_ >= s->Deadline()) self->FinishStream(s.get(), "timeout");
                        else self->OpenStreamOnConnection(s);
                    }
                }
                break;

            case picoquic_callback_stream_data:
            case picoquic_callback_stream_fin: {
                // Server-initiated unidirectional streams (control/QPACK) have (stream_id & 3) == 3.
                if ((stream_id & 3u) != 0u) {
                    self->ConsumeServerUniStream(stream_id, bytes, length);
                    break;
                }
                auto it = self->active_streams_.find(stream_id);
                if (it == self->active_streams_.end()) break;
                std::shared_ptr<QuicStream> s = it->second;
                if (bytes && length > 0) {
                    if (!self->FeedH3Stream(s.get(), bytes, length)) {
                        self->EraseStreamIfPresent(stream_id);
                        break;
                    }
                }
                if (event == picoquic_callback_stream_fin && !s->done) {
                    self->active_streams_.erase(stream_id);
                    if (!s->headers_done || s->h3_state != 0 || s->vpos != 0 || s->frame_rem != 0 ||
                        (s->has_length && s->remaining > 0)) {
                        self->FinishStream(s.get(), "Truncated HTTP/3 response");
                    } else {
                        self->FinishStream(s.get(), "");
                    }
                }
                break;
            }

            case picoquic_callback_stop_sending: {
                // Stop only the request upload. The response can still arrive (RFC 9114, 4.1).
                if ((stream_id & 3u) == 0u) {
                    const auto* stream = picoquic_find_stream(cnx, stream_id);
                    if (stream) picoquic_reset_stream(cnx, stream_id, stream->remote_stop_error);
                }
                break;
            }

            case picoquic_callback_stream_reset: {
                auto it = self->active_streams_.find(stream_id);
                if (it != self->active_streams_.end()) {
                    std::shared_ptr<QuicStream> owned = it->second;
                    self->active_streams_.erase(it);
                    // Retire this connection after two early resets. Let other streams finish.
                    if (!owned->headers_done && ++self->early_resets_ == 2) self->Drain();
                    self->FinishStream(owned.get(), "HTTP/3 stream reset");
                }
                break;
            }

            case picoquic_callback_close:
            case picoquic_callback_application_close:
            case picoquic_callback_stateless_reset: {
                uint64_t le = picoquic_get_local_error(cnx);
                uint64_t re = picoquic_get_remote_error(cnx);
                std::string msg = self->handshake_done_ ? "QUIC connection closed" : "QUIC handshake failed";
                if (self->cert_verify_flags_ != 0) msg = "X509 certificate verify failed";
                else if (le || re) msg += " (" + net_util::Decimal(static_cast<int64_t>(le ? le : re)) + ")";
                if (!self->handshake_done_ && self->cert_verify_flags_ == 0 && self->TryNextAddress()) {
                    break;
                }
                if (!self->handshake_done_ && !self->current_address_.is_null() && !self->address_failed_) {
                    self->address_failed_ = true;
                    self->manager_->host()->QuicAdvanceAddress(self->dns_key_, self->current_address_);
                }
                self->CloseConnection(msg);
                break;
            }

            default:
                break;
        }
        return 0;
    }

    void ConsumeServerUniStream(uint64_t stream_id, const uint8_t* bytes, size_t length) {
        if (!bytes || length == 0) return;
        // Identify server HTTP/3 control stream (first byte == 0x00) and detect GOAWAY (0x07).
        if (!server_ctrl_known_ && server_uni_seen_.find(stream_id) == server_uni_seen_.end()) {
            server_uni_seen_.insert(stream_id);
            if (bytes[0] == 0x00) {
                server_ctrl_known_ = true;
                server_ctrl_id_ = stream_id;
                bytes += 1;
                length -= 1;
            } else {
                return;
            }
        }
        if (!server_ctrl_known_ || stream_id != server_ctrl_id_) return;
        size_t off = 0;
        while (off < length) {
            if (ctrl_state_ == 0 || ctrl_state_ == 1) {
                if (ctrl_vpos_ == 0) ctrl_vneed_ = static_cast<size_t>(1u) << (bytes[off] >> 6);
                ctrl_vbuf_[ctrl_vpos_++] = bytes[off++];
                if (ctrl_vpos_ == ctrl_vneed_) {
                    uint64_t val = DecodeQuicVarintExact(ctrl_vbuf_, ctrl_vneed_);
                    ctrl_vpos_ = ctrl_vneed_ = 0;
                    if (ctrl_state_ == 0) {
                        ctrl_frame_type_ = val;
                        ctrl_state_ = 1;
                        if (val == 0x07) {
                            Drain();
                        }
                    } else {
                        ctrl_frame_rem_ = val;
                        ctrl_state_ = ctrl_frame_rem_ == 0 ? 0 : 2;
                    }
                }
            } else {
                size_t take = std::min<size_t>(length - off, static_cast<size_t>(std::min<uint64_t>(ctrl_frame_rem_, length - off)));
                off += take;
                ctrl_frame_rem_ -= take;
                if (ctrl_frame_rem_ == 0) ctrl_state_ = 0;
            }
        }
    }

    void EraseStreamIfPresent(uint64_t sid) {
        auto it = active_streams_.find(sid);
        if (it != active_streams_.end() && it->second->done) {
            active_streams_.erase(it);
        }
    }

    bool FeedH3Stream(QuicStream* s, const uint8_t* data, size_t len) {
        size_t off = 0;
        while (off < len && !s->done) {
            if (s->h3_state == 0 || s->h3_state == 1) {
                if (s->vpos == 0) s->vneed = static_cast<size_t>(1u) << (data[off] >> 6);
                s->vbuf[s->vpos++] = data[off++];
                if (s->vpos == s->vneed) {
                    uint64_t val = DecodeQuicVarintExact(s->vbuf, s->vneed);
                    s->vpos = s->vneed = 0;
                    if (s->h3_state == 0) {
                        s->frame_type = val;
                        if (val == 0x04 || val == 0x07 || val == 0x0D) {
                            FinishStream(s, "Invalid HTTP/3 frame on request stream");
                            return false;
                        }
                        s->h3_state = 1;
                    } else {
                        s->frame_rem = val;
                        if (s->frame_type == 0x01) {
                            s->hdr_buf.clear();
                            if (val > kMaxHeaderBytes) {
                                FinishStream(s, "HTTP/3 headers exceed limit");
                                return false;
                            }
                        }
                        if (s->frame_rem == 0) {
                            if (s->frame_type == 0x01 && !s->headers_done) {
                                FinishStream(s, "Empty HTTP/3 headers");
                                return false;
                            }
                            s->h3_state = 0;
                        } else {
                            s->h3_state = 2;
                        }
                    }
                }
            } else {
                size_t take = len - off;
                if (static_cast<uint64_t>(take) > s->frame_rem) take = static_cast<size_t>(s->frame_rem);
                if (s->frame_type == 0x00) {
                    if (!s->headers_done) {
                        FinishStream(s, "HTTP/3 DATA before HEADERS");
                        return false;
                    }
                    if (s->has_length) {
                        if (take > s->remaining) {
                            FinishStream(s, "HTTP/3 body exceeded Content-Length");
                            return false;
                        }
                        s->remaining -= take;
                    }
                    if (!StreamBody(s, reinterpret_cast<const char*>(data + off), take)) return false;
                } else if (s->frame_type == 0x01) {
                    if (!s->headers_done) {
                        if (s->hdr_buf.size() + take > kMaxHeaderBytes) {
                            FinishStream(s, "HTTP/3 headers exceed limit");
                            return false;
                        }
                        s->hdr_buf.insert(s->hdr_buf.end(), data + off, data + off + take);
                    }
                }
                off += take;
                s->frame_rem -= take;
                if (s->frame_rem == 0) {
                    s->h3_state = 0;
                    if (s->frame_type == 0x01 && !s->headers_done) {
                        if (!HandleResponseHeaders(s)) return false;
                    }
                }
            }
        }
        return !s->done;
    }

    bool HandleResponseHeaders(QuicStream* s) {
        int status = 0;
        std::vector<std::pair<std::string, std::string>> fields;
        if (!ParseQpackHeaderBlock(s->hdr_buf.data(), s->hdr_buf.size(), &status, &fields)) {
            FinishStream(s, "Invalid HTTP/3 QPACK headers");
            return false;
        }
        s->hdr_buf.clear();
        if (status >= 100 && status < 200 && status != 101) return true;
        if (status == 101) { FinishStream(s, "HTTP upgrade unsupported"); return false; }

        std::string encoding;
        for (const auto& kv : fields) {
            if (kv.first == "content-length") {
                uint64_t n = 0;
                if (!net_util::Number(kv.second, 10, &n) || (s->has_length && n != s->remaining)) {
                    FinishStream(s, "Invalid Content-Length");
                    return false;
                }
                s->has_length = true;
                s->remaining = n;
            } else if (kv.first == "content-encoding") {
                encoding = net_util::Lower(kv.second);
            } else if (s->media && kv.first == "content-type") {
                std::string ct = net_util::Lower(kv.second);
                if (ct.compare(0, 6, "audio/") == 0) s->track = "audio";
                else if (ct.compare(0, 6, "video/") == 0) s->track = "video";
            }
        }
        if (!encoding.empty() && encoding != "identity" && encoding != "gzip") {
            FinishStream(s, "Unsupported HTTP content encoding");
            return false;
        }
        s->headers_done = true;

        const bool empty = s->method == "HEAD" || status == 204 || status == 304 || (s->has_length && s->remaining == 0);
        if (s->media && (status == 403 || status == 503)) Drain();
        if (encoding == "gzip" && !empty) {
            if (inflateInit2(&s->inflater, 16 + MAX_WBITS) != Z_OK) {
                FinishStream(s, "Gzip initialization failed");
                return false;
            }
            s->gzip = true;
        }

        if (status >= 200 && status < 400)
            manager_->host()->QuicNotifyHostHealthy(pool_key_, s->route == QuicRoute::AfterTcp);

        std::string exposed_headers;
        for (const auto& kv : fields) {
            if (s->gzip && (kv.first == "content-encoding" || kv.first == "content-length")) continue;
            exposed_headers += kv.first + ": " + kv.second + "\r\n";
        }
        pp::VarDictionary m;
        m.Set("type", "headers");
        m.Set("id", s->id);
        m.Set("status", status);
        m.Set("statusText", "");
        m.Set("headers", exposed_headers);
        if (s->diagnostics) m.Set("diagnostic", s->Diagnostics(Phase(*s)));
        manager_->host()->QuicDeliver(m);
        if (s->done) return false;
        if (empty) {
            FinishStream(s, "");
            return false;
        }
        return true;
    }

    bool StreamBody(QuicStream* s, const char* data, size_t length) {
        if (!s->gzip) return StreamOutput(s, data, length);
        if (!length) return true;
        if (s->gzip_done) { FinishStream(s, "Unexpected bytes after gzip stream"); return false; }
        s->inflater.next_in = reinterpret_cast<Bytef*>(const_cast<char*>(data));
        s->inflater.avail_in = static_cast<uInt>(length);
        do {
            char decoded[16384];
            s->inflater.next_out = reinterpret_cast<Bytef*>(decoded);
            s->inflater.avail_out = sizeof(decoded);
            const int r = inflate(&s->inflater, Z_NO_FLUSH);
            if (r != Z_OK && r != Z_STREAM_END && r != Z_BUF_ERROR) {
                FinishStream(s, "Invalid gzip response");
                return false;
            }
            if (!StreamOutput(s, decoded, sizeof(decoded) - s->inflater.avail_out)) return false;
            if (r == Z_STREAM_END) {
                s->gzip_done = true;
                if (s->inflater.avail_in) {
                    FinishStream(s, "Unexpected bytes after gzip stream");
                    return false;
                }
                break;
            }
            if (r == Z_BUF_ERROR && s->inflater.avail_in) {
                FinishStream(s, "Invalid gzip response");
                return false;
            }
        } while (s->inflater.avail_in || !s->inflater.avail_out);
        return true;
    }

    bool StreamOutput(QuicStream* s, const char* data, size_t length) {
        if (!length) return true;
        s->received += length;
        if (s->received > kMaxResponseBytes) {
            FinishStream(s, "Response exceeds 64 MiB; use media ranges");
            return false;
        }
        if (manager_->host()->QuicNativeBytes(s->id, data, length)) return true;
        if (s->text && s->utf8_error) return true;
        s->output.insert(s->output.end(), data, data + length);
        if (s->output.size() >= (s->media ? 262144 : s->text ? 65536 : 32768)) FlushStream(s, false);
        return true;
    }

    void FlushStream(QuicStream* s, bool final_flush) {
        if (s->output.empty()) return;
        if (s->text) {
            if (s->utf8_error) { s->output.clear(); return; }
            size_t valid_bytes = 0;
            if (!net_util::Utf8ValidPrefix(s->output.data(), s->output.size(), final_flush, &valid_bytes)) {
                s->utf8_error = true;
                s->output.clear();
                return;
            }
            if (!valid_bytes) return;
            pp::Var chunk(std::string(s->output.data(), valid_bytes));
            if (!chunk.is_string()) { s->utf8_error = true; s->output.clear(); return; }
            pp::VarDictionary m;
            m.Set("type", "data");
            m.Set("id", s->id);
            m.Set("bytes", static_cast<int>(valid_bytes));
            m.Set("body", chunk);
            manager_->host()->QuicDeliver(m);
            s->output.erase(s->output.begin(), s->output.begin() + valid_bytes);
            return;
        }
        pp::VarArrayBuffer buffer(static_cast<uint32_t>(s->output.size()));
        memcpy(buffer.Map(), s->output.data(), s->output.size());
        buffer.Unmap();
        pp::VarDictionary m;
        m.Set("type", "data");
        m.Set("id", s->id);
        m.Set("body", buffer);
        manager_->host()->QuicDeliver(m);
        s->output.clear();
    }

    void FinishStream(QuicStream* s, const std::string& error) {
        if (!s || s->done) return;
        s->done = true;
        manager_->UnregisterStream(s->id);
        const std::string final_error = error.empty() && s->gzip && !s->gzip_done ? "Truncated gzip response" : error;

        // A reset can precede the first response on either a new or a pooled connection.
        // After queueing a mutation, delivery is uncertain and it must never be replayed.
        const bool pre_send = (s->sent_bytes == 0);
        const bool is_dns_error = final_error.compare(0, 3, "DNS") == 0 ||
                                  (!handshake_done_ && addresses_.empty() && final_error == "timeout");
        const bool replayable = !is_dns_error && final_error != "abort" && !s->headers_done &&
                                s->received == 0 && (pre_send || s->safe_read);

        if (!final_error.empty() && s->route == QuicRoute::TryFirst && replayable) {
            const bool record_cooldown = !s->reused_conn;
            manager_->host()->QuicFallbackToTcp(s->id, s->original_message, record_cooldown);
            return;
        }

        if (!final_error.empty() && s->route == QuicRoute::AfterTcp && !s->reused_conn &&
            !handshake_done_ && !addresses_.empty() && !is_dns_error && final_error != "abort") {
            manager_->host()->QuicNotifyHostFailed(pool_key_);
        }

        if (final_error.empty()) FlushStream(s, true);
        pp::VarDictionary m;
        m.Set("type", final_error.empty() ? "done" : "error");
        m.Set("id", s->id);
        if (final_error.empty() && s->utf8_error) m.Set("utf8Error", true);
        if (s->diagnostics) m.Set("diagnostic", s->Diagnostics(Phase(*s)));
        if (!final_error.empty()) {
            const bool is_timeout = (final_error == "timeout" || final_error == "QUIC handshake timeout");
            m.Set("error", final_error);
            m.Set("stage", Phase(*s));
            m.Set("sent", static_cast<double>(s->sent_bytes));
            m.Set("reused", s->reused_conn);
            m.Set("retryable", replayable && !is_timeout);
        }
        manager_->host()->QuicDeliver(m);
    }

    bool CompleteSend(int32_t result) {
        GetCore()->ReleaseResource(tx_to_addr_);
        tx_to_addr_ = 0;
        tx_pending_ = false;
        if (closed_) return false;  // Close() still delivers PP_ERROR_ABORTED.
        if (result < 0) {
            CloseConnection("UDP send: " + net_util::Decimal(result));
            return false;
        }
        return true;
    }

    static void OnTxDone(void* user_data, int32_t result) {
        QuicConnection* self = static_cast<QuicConnection*>(user_data);
        if (self->CompleteSend(result) && !self->retrying_address_) {
            self->PumpSend();
            self->ScheduleWake();
        }
        self->Release();
    }

    void PumpSend() {
        if (!active_ || closed_ || retrying_address_ || in_incoming_ || !quic_ || !udp_sock_ || tx_pending_) return;
        const PPB_UDPSocket_1_0* udp = GetUdp();
        const PPB_Core_1_0* core = GetCore();
        for (int iter = 0; iter < 64; ++iter) {
            if (tx_pending_ || closed_) break;
            size_t send_len = 0;
            struct sockaddr_storage addr_to{}, addr_from{};
            int if_index = 0;
            picoquic_connection_id_t log_cid{};
            picoquic_cnx_t* last_cnx = nullptr;
            uint64_t now = picoquic_current_time();
            int rc = picoquic_prepare_next_packet(
                quic_, now, tx_buf_, sizeof(tx_buf_), &send_len,
                &addr_to, &addr_from, &if_index, &log_cid, &last_cnx);
            if (rc != 0 || send_len == 0) break;

            PP_Resource dst = pp_peer_addr_;
            if (addr_to.ss_family == AF_INET) {
                const struct sockaddr_in* sin = reinterpret_cast<const struct sockaddr_in*>(&addr_to);
                uint8_t ip4[4];
                memcpy(ip4, &sin->sin_addr.s_addr, 4);
                dst = MakePepperIPv4(manager_->host()->QuicInstance()->pp_instance(), ip4, ntohs(sin->sin_port));
            } else {
                core->AddRefResource(dst);
            }
            if (!dst) { CloseConnection("UDP: destination unavailable"); break; }

            tx_to_addr_ = dst;
            AddRef();
            PP_CompletionCallback cb = PP_MakeOptionalCompletionCallback(OnTxDone, this);
            int32_t src = udp->SendTo(udp_sock_, reinterpret_cast<const char*>(tx_buf_),
                                      static_cast<int32_t>(send_len), dst, cb);
            if (src == PP_OK_COMPLETIONPENDING) {
                tx_pending_ = true;
                break;
            }
            bool sent = CompleteSend(src);
            Release();
            if (!sent) break;
        }
    }

    void HandleRxPacket(int32_t nbytes) {
        if (!active_ || closed_ || retrying_address_ || !quic_ || nbytes <= 0) {
            if (rx_addr_) { GetCore()->ReleaseResource(rx_addr_); rx_addr_ = 0; }
            return;
        }
        struct sockaddr_in from_sa = peer_sa_;
        if (rx_addr_) {
            PP_NetAddress_IPv4 v4{};
            if (GetNetAddr()->DescribeAsIPv4Address(rx_addr_, &v4)) {
                from_sa.sin_family = AF_INET;
                from_sa.sin_port = v4.port;
                memcpy(&from_sa.sin_addr.s_addr, v4.addr, 4);
            }
            GetCore()->ReleaseResource(rx_addr_);
            rx_addr_ = 0;
        }
        uint64_t now = picoquic_current_time();
        AddRef();
        in_incoming_ = true;
        picoquic_incoming_packet(
            quic_, rx_buf_, static_cast<size_t>(nbytes),
            reinterpret_cast<struct sockaddr*>(&from_sa),
            reinterpret_cast<struct sockaddr*>(&local_sa_),
            0, 0, now);
        in_incoming_ = false;
        Release();
    }

    static void OnContinueRecv(void* user_data, int32_t) {
        QuicConnection* self = static_cast<QuicConnection*>(user_data);
        self->recv_resched_pending_ = false;
        if (self->active_ && !self->closed_ && !self->retrying_address_) {
            self->PumpRecv();
            self->ScheduleWake();
        }
        self->Release();
    }

    static void OnRxDone(void* user_data, int32_t result) {
        QuicConnection* self = static_cast<QuicConnection*>(user_data);
        self->recv_pending_ = false;
        if (!self->active_ || self->closed_ || self->retrying_address_) {
            if (self->rx_addr_) { GetCore()->ReleaseResource(self->rx_addr_); self->rx_addr_ = 0; }
            self->Release();
            return;
        }
        if (result >= 0) {
            self->HandleRxPacket(result);
            self->PumpSend();
            if (!self->closed_ && !self->retrying_address_) {
                self->PumpRecv();
                self->ScheduleWake();
            }
        } else if (result != PP_ERROR_ABORTED) {
            self->CloseConnection("UDP recv: " + net_util::Decimal(result));
        }
        self->Release();
    }

    void PumpRecv() {
        if (!active_ || closed_ || retrying_address_ || !udp_sock_ || recv_pending_) return;
        const PPB_UDPSocket_1_0* udp = GetUdp();
        bool hit_sync_cap = false;
        for (int iter = 0; iter < 64; ++iter) {
            if (!active_ || closed_ || retrying_address_) break;
            rx_addr_ = 0;
            AddRef();
            PP_CompletionCallback cb = PP_MakeOptionalCompletionCallback(OnRxDone, this);
            int32_t rc = udp->RecvFrom(udp_sock_, reinterpret_cast<char*>(rx_buf_),
                                       static_cast<int32_t>(sizeof(rx_buf_)), &rx_addr_, cb);
            if (rc == PP_OK_COMPLETIONPENDING) {
                recv_pending_ = true;
                break;
            }
            Release();
            // Empty UDP datagrams consume a read too. Keep draining up to the same cap.
            if (rc >= 0) {
                HandleRxPacket(rc);
                if ((iter & 7) == 7) PumpSend();
                if (iter == 63) hit_sync_cap = true;
            } else {
                if (rx_addr_) { GetCore()->ReleaseResource(rx_addr_); rx_addr_ = 0; }
                if (rc != PP_ERROR_ABORTED) {
                    CloseConnection("UDP recv: " + net_util::Decimal(rc));
                }
                break;
            }
        }
        PumpSend();

        // Reschedule immediately if all 64 synchronous reads succeeded without returning PENDING.
        if (hit_sync_cap && active_ && !closed_ && !retrying_address_ && !recv_pending_ && !recv_resched_pending_) {
            recv_resched_pending_ = true;
            AddRef();
            GetCore()->CallOnMainThread(0, PP_MakeCompletionCallback(OnContinueRecv, this), 0);
        }
    }

    static void OnWakeTimer(void* user_data, int32_t) {
        WakeCtx* ctx = static_cast<WakeCtx*>(user_data);
        QuicConnection* self = ctx->conn;
        uint32_t gen = ctx->gen;
        delete ctx;
        if (self->active_ && !self->closed_ && !self->retrying_address_ && gen == self->wake_gen_) {
            self->wake_due_ = 0;
            const double now_ticks = pp::Module::Get()->core()->GetTimeTicks();
            // Expire the idle connection or individual streams that exceeded their deadline.
            if (self->handshake_done_ && !self->has_streams() &&
                (self->draining_ || now_ticks - self->last_activity_ >= kIdlePoolSeconds)) {
                self->CloseConnection("");
                self->Release();
                return;
            }
            std::vector<uint64_t> timed_out;
            for (const auto& kv : self->active_streams_) {
                if (now_ticks >= kv.second->Deadline()) timed_out.push_back(kv.first);
            }
            for (uint64_t sid : timed_out) {
                auto it = self->active_streams_.find(sid);
                if (it != self->active_streams_.end()) {
                    std::shared_ptr<QuicStream> s = it->second;
                    self->active_streams_.erase(it);
                    if (self->cnx_) {
                        picoquic_reset_stream(self->cnx_, sid, H3ZERO_REQUEST_CANCELLED);
                        picoquic_stop_sending(self->cnx_, sid, H3ZERO_REQUEST_CANCELLED);
                    }
                    self->FinishStream(s.get(), "timeout");
                }
            }
            if (!self->closed_) {
                self->PumpSend();
                if (self->cnx_ && picoquic_get_cnx_state(self->cnx_) == picoquic_state_disconnected) {
                    self->CloseConnection("QUIC connection disconnected");
                } else {
                    self->ScheduleWake();
                }
            }
        }
        self->Release();
    }

    void ScheduleWake() {
        if (!active_ || closed_ || retrying_address_ || !quic_) return;
        uint64_t now = picoquic_current_time();
        int64_t max_delay = has_streams() ? 100000 : 1000000;
        int64_t delay_us = picoquic_get_next_wake_delay(quic_, now, max_delay);
        if (delay_us < 0) delay_us = 0;
        if (delay_us > max_delay) delay_us = max_delay;
        const double ticks = pp::Module::Get()->core()->GetTimeTicks();
        double due = ticks + delay_us / 1000000.0;
        if (handshake_done_ && !has_streams()) {
            due = draining_ ? ticks : std::min(due, last_activity_ + kIdlePoolSeconds);
        }
        for (const auto& kv : active_streams_)
            due = std::min(due, kv.second->Deadline());
        // Incoming traffic must not postpone an existing timer on a sibling stream.
        delay_us = static_cast<int64_t>(std::max(0.0, due - ticks) * 1000000.0);
        int32_t delay_ms = static_cast<int32_t>((delay_us + 999) / 1000);
        if (delay_ms < 1) delay_ms = 1;
        const double scheduled = ticks + delay_ms / 1000.0;
        if (wake_due_ && wake_due_ <= scheduled) return;
        wake_due_ = scheduled;
        WakeCtx* w = new WakeCtx{this, ++wake_gen_};
        AddRef();
        GetCore()->CallOnMainThread(delay_ms, PP_MakeCompletionCallback(OnWakeTimer, w), 0);
    }

    QuicManager* manager_;
    std::string host_;
    int port_;
    std::string pool_key_, dns_key_;
    pp::CompletionCallbackFactory<QuicConnection> callbacks_;
    pp::HostResolver resolver_;

    int refcount_ = 1;
    bool active_ = true;
    bool closed_ = false;
    bool draining_ = false;
    unsigned early_resets_ = 0;
    const char* pre_send_phase_ = "dns";
    bool in_incoming_ = false;
    bool destroy_scheduled_ = false;
    bool handshake_done_ = false;
    bool h3_inited_ = false;
    bool cert_cb_seen_ = false;
    uint32_t cert_verify_flags_ = 0;

    std::vector<pp::NetAddress> addresses_;
    size_t address_index_ = 0;
    size_t next_address_index_ = 0;
    size_t address_tries_ = 0;
    uint16_t tried_mask_ = 0;
    bool address_failed_ = false;
    bool retrying_address_ = false;
    pp::NetAddress current_address_;
    struct sockaddr_in peer_sa_{};
    struct sockaddr_in local_sa_{};
    PP_Resource pp_peer_addr_ = 0;

    PP_Resource udp_sock_ = 0;
    bool recv_pending_ = false;
    bool recv_resched_pending_ = false;
    uint8_t rx_buf_[2048] = {};
    PP_Resource rx_addr_ = 0;

    bool tx_pending_ = false;
    uint8_t tx_buf_[PICOQUIC_MAX_PACKET_SIZE] = {};
    PP_Resource tx_to_addr_ = 0;

    picoquic_quic_t* quic_ = nullptr;
    picoquic_cnx_t* cnx_ = nullptr;
    uint32_t wake_gen_ = 0;
    double wake_due_ = 0;
    uint32_t hs_gen_ = 0;
    double hs_started_ticks_ = 0;
    double hs_done_ticks_ = 0;
    double last_activity_ = 0;

    // Server control stream GOAWAY tracker
    bool server_ctrl_known_ = false;
    uint64_t server_ctrl_id_ = 0;
    std::set<uint64_t> server_uni_seen_;
    int ctrl_state_ = 0;
    uint8_t ctrl_vbuf_[8] = {};
    size_t ctrl_vpos_ = 0, ctrl_vneed_ = 0;
    uint64_t ctrl_frame_type_ = 0, ctrl_frame_rem_ = 0;

    std::vector<std::shared_ptr<QuicStream>> pending_streams_;
    std::map<uint64_t, std::shared_ptr<QuicStream>> active_streams_;
};

QuicManager::QuicManager(QuicHost* host)
    : host_(host), available_(GetUdp() != nullptr && GetNetAddr() != nullptr && GetCore() != nullptr),
      shutting_down_(false) {}

QuicManager::~QuicManager() {
    shutting_down_ = true;
    pool_.clear();
    stream_owner_.clear();
    std::set<QuicConnection*> conns = std::move(live_conns_);
    live_conns_.clear();
    for (QuicConnection* conn : conns) {
        conn->ShutdownImmediate();
        conn->Release();
    }
}

bool QuicManager::IsAvailable() const { return available_; }

void QuicManager::EvictIdleConnections(double now) {
    std::vector<QuicConnection*> to_close;
    QuicConnection* oldest_idle = nullptr;
    for (auto it = pool_.begin(); it != pool_.end(); ) {
        QuicConnection* c = it->second;
        if (!c->IsReusable(now)) {
            if (!c->has_streams()) to_close.push_back(c);
            it = pool_.erase(it);
        } else {
            if (!c->has_streams() && (!oldest_idle || c->last_activity() < oldest_idle->last_activity())) {
                oldest_idle = c;
            }
            ++it;
        }
    }
    if (pool_.size() >= kMaxPooledConns && oldest_idle) {
        pool_.erase(oldest_idle->pool_key());
        to_close.push_back(oldest_idle);
    }
    for (QuicConnection* c : to_close) c->CloseConnection("");
}

bool QuicManager::Submit(const pp::VarDictionary& message, QuicRoute route) {
    if (!available_) return false;
    std::shared_ptr<QuicStream> stream(new QuicStream());
    if (!stream->BuildFromMessage(message, route)) {
        pp::VarDictionary e;
        e.Set("type", "error");
        e.Set("id", message.Get("id").AsInt());
        e.Set("error", "Invalid HTTP request");
        e.Set("retryable", false);
        host_->QuicDeliver(e);
        return true;
    }

    const int id = stream->id;
    const bool fresh = message.Get("freshConnection").is_bool() && message.Get("freshConnection").AsBool();
    const std::string key = net_util::Lower(stream->host) + ":" + net_util::Decimal(stream->port);
    const double now = pp::Module::Get()->core()->GetTimeTicks();

    EvictIdleConnections(now);

    QuicConnection* conn = nullptr;
    auto it = pool_.find(key);
    if (it != pool_.end()) {
        if (!fresh && it->second->IsReusable(now)) {
            conn = it->second;
        } else {
            QuicConnection* old = it->second;
            old->Drain();
            if (!old->has_streams()) old->CloseConnection("");
        }
    }

    if (!conn) {
        conn = new QuicConnection(this, stream->host, stream->port, key);
        live_conns_.insert(conn);
        pool_[key] = conn;
        stream_owner_[id] = conn;
        conn->AttachStream(stream);
        conn->Start();
    } else {
        stream_owner_[id] = conn;
        conn->AttachStream(stream);
    }
    return true;
}

bool QuicManager::Abort(int id) {
    auto it = stream_owner_.find(id);
    if (it == stream_owner_.end()) return false;
    QuicConnection* conn = it->second;
    conn->AbortStream(id);
    return true;
}

bool QuicManager::HasRequest(int id) const {
    return stream_owner_.count(id) != 0;
}

size_t QuicManager::ActiveCount() const {
    return stream_owner_.size();
}

void QuicManager::DisableDiagnostics() {
    for (QuicConnection* conn : live_conns_) conn->DisableDiagnostics();
}

void QuicManager::CollectDiagnostics(pp::VarArray* active, uint32_t* index) const {
    for (QuicConnection* conn : live_conns_) conn->CollectDiagnostics(active, index);
}

void QuicManager::UnregisterStream(int id) {
    stream_owner_.erase(id);
}

void QuicManager::DetachConnection(QuicConnection* conn) {
    auto it = pool_.find(conn->pool_key());
    if (it != pool_.end() && it->second == conn) {
        pool_.erase(it);
    }
}

void QuicManager::ReleaseLiveConnection(QuicConnection* conn) {
    if (live_conns_.erase(conn) > 0) {
        conn->Release();
    }
}
