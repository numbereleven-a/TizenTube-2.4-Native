#pragma once
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <vector>
#include "ppapi/cpp/instance.h"
#include "ppapi/cpp/net_address.h"
#include "ppapi/cpp/var_array.h"
#include "ppapi/cpp/var_dictionary.h"
#include "mbedtls/x509_crt.h"

class QuicHost {
public:
    virtual ~QuicHost() {}
    virtual pp::Instance* QuicInstance() = 0;
    virtual mbedtls_x509_crt* QuicRoots() = 0;
    virtual void QuicDeliver(const pp::VarDictionary& message) = 0;
    virtual bool QuicNativeBytes(int id, const char* data, size_t size) = 0;
    virtual bool QuicAddresses(const std::string& dns_key, std::vector<pp::NetAddress>* out, size_t* start) = 0;
    virtual void QuicRememberAddresses(const std::string& dns_key, const std::vector<pp::NetAddress>& addresses) = 0;
    virtual void QuicMarkAddressHealthy(const std::string& dns_key, const pp::NetAddress& address) = 0;
    virtual void QuicAdvanceAddress(const std::string& dns_key, const pp::NetAddress& failed) = 0;
    virtual bool QuicCurrentAddressIndex(const std::string& dns_key, const std::vector<pp::NetAddress>& list, size_t* out) const = 0;
    virtual void QuicFallbackToTcp(int id, const pp::VarDictionary& original_message, bool record_cooldown) = 0;
    virtual void QuicNotifyHostHealthy(const std::string& host_key, bool after_tcp) = 0;
    virtual void QuicNotifyHostFailed(const std::string& host_key) = 0;
};

class QuicConnection;
struct QuicStream;
enum class QuicRoute { Only, TryFirst, AfterTcp };

class QuicManager {
public:
    explicit QuicManager(QuicHost* host);
    ~QuicManager();

    bool IsAvailable() const;
    bool Submit(const pp::VarDictionary& message, QuicRoute route);
    bool Abort(int id);
    bool HasRequest(int id) const;
    size_t ActiveCount() const;
    void DisableDiagnostics();
    void CollectDiagnostics(pp::VarArray* active, uint32_t* index) const;

    // Internal hooks called by QuicConnection
    QuicHost* host() const { return host_; }
    bool shutting_down() const { return shutting_down_; }
    void UnregisterStream(int id);
    void DetachConnection(QuicConnection* conn);
    void ReleaseLiveConnection(QuicConnection* conn);

private:
    void EvictIdleConnections(double now);

    QuicHost* host_;
    bool available_;
    bool shutting_down_;
    std::map<std::string, QuicConnection*> pool_;
    std::set<QuicConnection*> live_conns_;
    std::map<int, QuicConnection*> stream_owner_;
};
