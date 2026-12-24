import Foundation
import Security

/// Where each computer's token lives: the Keychain, this device only, never synced and never restored to another
/// device from a backup (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`).
protocol TokenStore: Sendable {
    func token(for computer: String) -> String?
    func save(_ token: String, for computer: String) throws
    func remove(for computer: String)
    func removeAll()
}

struct KeychainError: Error, Equatable {
    var status: OSStatus
}

struct Keychain: TokenStore {
    var service = "com.frozenpop.opmremote.token"

    private func base(_ computer: String?) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any
        ]
        if let computer { q[kSecAttrAccount as String] = computer }
        return q
    }

    func token(for computer: String) -> String? {
        var q = base(computer)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func save(_ token: String, for computer: String) throws {
        remove(for: computer)
        var q = base(computer)
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(q as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    func remove(for computer: String) {
        SecItemDelete(base(computer) as CFDictionary)
    }

    func removeAll() {
        SecItemDelete(base(nil) as CFDictionary)
    }

    /// The item's protection class, for tests.
    func accessibility(for computer: String) -> String? {
        var q = base(computer)
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let attrs = out as? [String: Any] else { return nil }
        return attrs[kSecAttrAccessible as String] as? String
    }
}

/// Tokens in memory, for tests and the demo.
final class MemoryTokens: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: [String: String] = [:]

    func token(for computer: String) -> String? { lock.withLock { tokens[computer] } }
    func save(_ token: String, for computer: String) throws { lock.withLock { tokens[computer] = token } }
    func remove(for computer: String) { _ = lock.withLock { tokens.removeValue(forKey: computer) } }
    func removeAll() { lock.withLock { tokens = [:] } }
}
