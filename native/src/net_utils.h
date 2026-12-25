#pragma once
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include "ppapi/cpp/net_address.h"
#include "ppapi/cpp/var_dictionary.h"

namespace net_util {

inline bool IsSafeRead(const std::string& method, const std::string& host, const pp::VarDictionary& request) {
    return method == "GET" || method == "HEAD" ||
           (method == "POST" && host == "www.youtube.com" &&
            request.Get("readOnlyPost").is_bool() && request.Get("readOnlyPost").AsBool());
}

// Negative ids belong to the native player (6s stall limit). JS allows at least 15s.
inline int FallbackDelayMs(int id) {
    return id < 0 ? 3000 : 7500;
}

inline std::string Lower(std::string s) {
    for (size_t i = 0; i < s.size(); ++i) s[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(s[i])));
    return s;
}

inline std::string Trim(const std::string& s) {
    const size_t start = s.find_first_not_of(" \t"), end = s.find_last_not_of(" \t");
    return start == std::string::npos ? "" : s.substr(start, end - start + 1);
}

inline std::string Decimal(int64_t n) {
    char text[32];
    snprintf(text, sizeof(text), "%lld", static_cast<long long>(n));
    return text;
}

inline bool Number(const std::string& s, unsigned base, uint64_t* n) {
    if (s.empty()) return false;
    *n = 0;
    for (char c : s) {
        unsigned d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : 99;
        if (d >= base || *n > (UINT64_MAX - d) / base) return false;
        *n = *n * base + d;
    }
    return true;
}

inline bool Utf8ValidPrefix(const char* data, size_t size, bool final_flush, size_t* valid_bytes) {
    size_t i = 0;
    while (i < size) {
        const uint8_t b0 = static_cast<uint8_t>(data[i]);
        if (b0 <= 0x7F) { ++i; continue; }
        size_t need = 0;
        if (b0 >= 0xC2 && b0 <= 0xDF) need = 2;
        else if (b0 >= 0xE0 && b0 <= 0xEF) need = 3;
        else if (b0 >= 0xF0 && b0 <= 0xF4) need = 4;
        else return false;
        if (i + need > size) {
            if (final_flush) return false;
            break;
        }
        const uint8_t b1 = static_cast<uint8_t>(data[i + 1]);
        if ((b1 & 0xC0) != 0x80) return false;
        if (need == 3) {
            if ((b0 == 0xE0 && b1 < 0xA0) || (b0 == 0xED && b1 >= 0xA0)) return false;
            if ((static_cast<uint8_t>(data[i + 2]) & 0xC0) != 0x80) return false;
        } else if (need == 4) {
            if ((b0 == 0xF0 && b1 < 0x90) || (b0 == 0xF4 && b1 >= 0x90)) return false;
            if ((static_cast<uint8_t>(data[i + 2]) & 0xC0) != 0x80 ||
                (static_cast<uint8_t>(data[i + 3]) & 0xC0) != 0x80) return false;
        }
        i += need;
    }
    *valid_bytes = i;
    return true;
}

inline bool SameAddress(const pp::NetAddress& a, const pp::NetAddress& b) {
    if (a.is_null() || b.is_null()) return false;
    PP_NetAddress_IPv4 va{}, vb{};
    return a.DescribeAsIPv4Address(&va) && b.DescribeAsIPv4Address(&vb) &&
           va.port == vb.port && memcmp(va.addr, vb.addr, sizeof(va.addr)) == 0;
}

}  // namespace net_util
