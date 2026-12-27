import Darwin

/// An address of one of the phone's network interfaces, as its 4 or 16 bytes.
struct InterfaceAddress: Equatable, Sendable {
    var name: String
    var isUp: Bool
    var address: [UInt8]
}

/// Which addresses the app talks to, and from which one of its own (ARCHITECTURE.md v16). Outside Tailscale the
/// connection isn't encrypted, so nothing goes out any other way.
enum Tailscale {
    /// The address `host` spells, if the app may connect to it at all: an IPv4 address in 100.64.0.0/10.
    static func peer(_ host: String) -> [UInt8]? {
        guard let address = ipv4(host) else { return nil }
        #if targetEnvironment(simulator)
        if isSimulatorsOwnComputer(address) { return address }
        #endif
        return isInRange(address) ? address : nil
    }

    /// The phone's own address that a connection to `peer` has to come from. Nil when Tailscale is off.
    @Sendable static func phoneAddress(for peer: [UInt8]) -> [UInt8]? {
        #if targetEnvironment(simulator)
        if isSimulatorsOwnComputer(peer) { return peer }
        #endif
        return phoneAddress(in: interfaces())
    }

    /// The 100.64.0.0/10 address of a `utun` interface that is up and also has an address in fd7a:115c:a1e0::/48, the
    /// test `src/main/remote/address.ts` makes on the computer. A carrier or a Wi-Fi network can hand out either one, so
    /// they count on no other kind of interface, and not spread over two. With several, the first by name.
    static func phoneAddress(in list: [InterfaceAddress]) -> [UInt8]? {
        let tunnels = Dictionary(grouping: list.filter { $0.isUp && $0.name.hasPrefix("utun") }, by: \.name)
        for (_, own) in tunnels.sorted(by: { $0.key < $1.key }) {
            if let v4 = own.first(where: { isInRange($0.address) }), own.contains(where: { isTailscaleV6($0.address) }) { return v4.address }
        }
        return nil
    }

    private static func isInRange(_ a: [UInt8]) -> Bool { a.count == 4 && a[0] == 100 && a[1] & 0xc0 == 64 }

    private static func isTailscaleV6(_ a: [UInt8]) -> Bool { a.count == 16 && a.starts(with: [0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0]) }

    /// Four decimal numbers, written the one usual way: `inet_pton` stops at a zero byte, so what it read has to spell the
    /// same text again.
    private static func ipv4(_ text: String) -> [UInt8]? {
        var bytes = [UInt8](repeating: 0, count: 4)
        guard inet_pton(AF_INET, text, &bytes) == 1, bytes.map(String.init).joined(separator: ".") == text else { return nil }
        return bytes
    }

    #if targetEnvironment(simulator)
    /// `test/fake-remote`, or an unpackaged OPM Desktop on this Mac. In no build for an iPhone.
    private static func isSimulatorsOwnComputer(_ address: [UInt8]) -> Bool { address == [127, 0, 0, 1] }
    #endif

    /// The addresses the phone has right now.
    static func interfaces() -> [InterfaceAddress] {
        var first: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&first) == 0 else { return [] }
        defer { freeifaddrs(first) }
        return sequence(first: first, next: { $0?.pointee.ifa_next }).compactMap { entry in
            guard let entry = entry?.pointee, let address = entry.ifa_addr else { return nil }
            let bytes: [UInt8]
            switch Int32(address.pointee.sa_family) {
            case AF_INET:
                bytes = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { withUnsafeBytes(of: $0.pointee.sin_addr, Array.init) }
            case AF_INET6:
                bytes = address.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { withUnsafeBytes(of: $0.pointee.sin6_addr, Array.init) }
            default: return nil
            }
            return InterfaceAddress(name: String(cString: entry.ifa_name), isUp: Int32(bitPattern: entry.ifa_flags) & IFF_UP != 0, address: bytes)
        }
    }
}
