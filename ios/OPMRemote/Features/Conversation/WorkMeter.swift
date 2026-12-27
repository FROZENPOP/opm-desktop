#if DEBUG
import Darwin
import Foundation
import QuartzCore

/// Writes how long the main thread has worked in all, every tenth of a second, for the tests that a conversation comes
/// to rest: a page that lays itself out over and over looks still, and keeps the phone busy.
enum WorkMeter {
    @MainActor
    static func start(_ path: String) {
        FileManager.default.createFile(atPath: path, contents: nil)
        guard !started, let file = FileHandle(forWritingAtPath: path) else { return }
        started = true
        let main = mach_thread_self()
        Thread.detachNewThread {
            while true {
                var info = thread_basic_info()
                var count = mach_msg_type_number_t(MemoryLayout<thread_basic_info>.size / MemoryLayout<integer_t>.size)
                let got = withUnsafeMutablePointer(to: &info) {
                    $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { thread_info(main, thread_flavor_t(THREAD_BASIC_INFO), $0, &count) }
                }
                if got == KERN_SUCCESS {
                    let worked = Double(info.user_time.seconds + info.system_time.seconds) * 1000 + Double(info.user_time.microseconds + info.system_time.microseconds) / 1000
                    file.write(Data("\(CACurrentMediaTime()) \(worked)\n".utf8))
                }
                Thread.sleep(forTimeInterval: 0.1)
            }
        }
    }

    @MainActor private static var started = false
}
#endif
