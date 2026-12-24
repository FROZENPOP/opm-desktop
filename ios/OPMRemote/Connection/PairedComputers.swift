import Foundation

/// A computer this phone has paired with. Everything here but the token, which lives in the Keychain.
struct PairedComputer: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var host: String
    var port: Int
    var platform: String
    var lastConnected: Date?
}

/// The list of paired computers and which one is in use, in the app's defaults. No secrets.
struct PairedComputers {
    var defaults: UserDefaults
    static let listKey = "pairedComputers"
    static let currentKey = "currentComputer"

    func load() -> [PairedComputer] {
        guard let data = defaults.data(forKey: Self.listKey) else { return [] }
        return (try? JSONDecoder().decode([PairedComputer].self, from: data)) ?? []
    }

    func save(_ list: [PairedComputer]) {
        defaults.set(try? JSONEncoder().encode(list), forKey: Self.listKey)
    }

    var currentID: String? {
        get { defaults.string(forKey: Self.currentKey) }
        nonmutating set { defaults.set(newValue, forKey: Self.currentKey) }
    }

    func clear() {
        defaults.removeObject(forKey: Self.listKey)
        defaults.removeObject(forKey: Self.currentKey)
    }
}

extension PairingCode {
    /// Reads a pairing code from the QR code's text or a pasted copy of it. Forgiving about what a phone's keyboard or
    /// a notes app does to quotes and white space.
    static func parse(_ text: String) -> PairingCode? {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        for (from, to) in [("“", "\""), ("”", "\""), ("„", "\""), ("‘", "'"), ("’", "'")] {
            s = s.replacingOccurrences(of: from, with: to)
        }
        guard let start = s.firstIndex(of: "{"), let end = s.lastIndex(of: "}") else { return nil }
        guard let code = try? JSONDecoder().decode(PairingCode.self, from: Data(s[start...end].utf8)) else { return nil }
        guard !code.host.isEmpty, (1...65535).contains(code.port), !code.code.isEmpty else { return nil }
        return code
    }
}
