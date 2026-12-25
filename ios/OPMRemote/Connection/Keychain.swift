import Foundation
import Security

/// Where each computer's token lives: the Keychain, this device only, never synced and never restored to another
/// device from a backup (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`).
protocol TokenStore: Sendable {
    /// Nil only when there is no token. Any other trouble throws: a locked phone still has its pairing.
    func token(for computer: String) throws -> String?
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

    func token(for computer: String) throws -> String? {
        var q = base(computer)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        return try Self.token(status: status, data: out as? Data)
    }

    /// What a read's result means.
    static func token(status: OSStatus, data: Data?) throws -> String? {
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
        guard let data, let token = String(data: data, encoding: .utf8) else { throw KeychainError(status: errSecDecode) }
        return token
    }

    func save(_ token: String, for computer: String) throws {
        let value: [String: Any] = [
            kSecValueData as String: Data(token.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        // In place when there is one: a save that fails must not cost the token that was there.
        var status = SecItemUpdate(base(computer) as CFDictionary, value as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(base(computer).merging(value) { $1 } as CFDictionary, nil)
        }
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
