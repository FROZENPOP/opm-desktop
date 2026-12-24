import Foundation
import os
import Synchronization

/// The app's only logging. It never receives a token or a pairing code: callers pass what happened, not the secrets.
/// Tests listen through `sink` to prove it.
enum Log {
    private static let logger = Logger(subsystem: "com.frozenpop.opmremote", category: "connection")
    static let sink = Mutex<(@Sendable (String) -> Void)?>(nil)

    static func info(_ message: String) {
        logger.info("\(message, privacy: .public)")
        sink.withLock { $0 }?(message)
    }
}
