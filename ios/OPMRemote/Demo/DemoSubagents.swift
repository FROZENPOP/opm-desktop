import Foundation

/// The demo's subagents: four at once and three in a row that go on while you look, and an old session with every way
/// one can end.
extension DemoData {
    static let fourID = "demo-6"
    static let chainID = "demo-7"
    static let endedID = "demo-8"

    private static func ago(_ seconds: Double) -> Double { (Date().timeIntervalSince1970 - seconds) * 1000 }

    private static func call(_ id: String, _ mode: String, _ list: [RemoteSubagent], state: String = "running", seconds: Double? = nil,
                             startedAt: Double? = nil, stopped: Bool? = nil) -> RemoteItem {
        .tool(.init(id: id, name: "subagent", title: list.first?.task ?? "", state: state, seconds: seconds, stopped: stopped,
                    startedAt: startedAt, subagents: .init(mode: mode, list: list)))
    }

    // MARK: Four at once

    static var fourItems: [RemoteItem] {
        [
            .user(id: "f-1", text: "Importing 2,000 photos takes four minutes. Find out why.", images: []),
            .text(id: "f-2", markdown: "I’ll look at four parts of the import at the same time."),
            call("f-3", "parallel", [
                .init(kind: "scout", task: "Find where photos are read from disk", state: "done", line: "src/import.ts (lines 10-62): opens each photo to copy it"),
                .init(kind: "scout", task: "Check how duplicates are detected", state: "running", line: "Read src/hash.ts"),
                .init(kind: "scout", task: "Look at how thumbnails are made", state: "running", line: "Grep sharp( in src"),
                .init(kind: "researcher", task: "Explain how the exifr package reads a file", state: "failed", line: "It ended unexpectedly")
            ], startedAt: ago(48))
        ]
    }

    static func fourScript(_ items: [RemoteItem]) -> [(Int, [RemoteOp])] {
        guard case .tool(var tool)? = items.last, var list = tool.subagents?.list else { return [] }
        func put() -> RemoteOp {
            tool.subagents?.list = list
            return .put(.tool(tool))
        }
        list[1].line = "Read src/duplicates.ts"
        let first = put()
        list[2] = .init(kind: "scout", task: list[2].task, state: "done", line: "src/thumbs.ts (lines 8-40): makes one at a time")
        let second = put()
        list[1] = .init(kind: "scout", task: list[1].task, state: "done", line: "src/hash.ts (lines 3-29): reads each photo in full to compare it")
        tool.state = "done"
        tool.seconds = 71
        let last = put()
        return [(8000, [first]), (7000, [second]), (8000, [last]),
                (500, [.put(.text(id: "f-4", markdown: "Each photo is read three times: to copy it, to compare it and for its date. Reading it once and passing the bytes on should save most of the four minutes."))])]
    }

    // MARK: Three in a row

    static var chainItems: [RemoteItem] {
        [
            .user(id: "c-1", text: "What would break if we moved to Node 24?", images: []),
            .tool(.init(id: "c-2", name: "read", title: "package.json", state: "done", seconds: 0.1, output: "{\n  \"engines\": { \"node\": \">=20\" }\n}")),
            call("c-3", "chain", [
                .init(kind: "scout", task: "List every package and its Node range", state: "done", line: "package.json (lines 12-34): 11 packages"),
                .init(kind: "researcher", task: "Explain what those two packages rely on", state: "running", line: "Read node_modules/sharp"),
                .init(kind: "scout", task: "Find where our code uses them", state: "waiting")
            ], startedAt: ago(72))
        ]
    }

    static func chainScript(_ items: [RemoteItem]) -> [(Int, [RemoteOp])] {
        guard case .tool(var tool)? = items.last, var list = tool.subagents?.list else { return [] }
        func put() -> RemoteOp {
            tool.subagents?.list = list
            return .put(.tool(tool))
        }
        list[1] = .init(kind: "researcher", task: list[1].task, state: "done", line: "Both load a file built for one version of Node")
        list[2] = .init(kind: "scout", task: list[2].task, state: "running")
        let first = put()
        list[2].line = "Grep sharp in src"
        let second = put()
        list[2] = .init(kind: "scout", task: list[2].task, state: "done", line: "src/icons.ts (lines 4-18): the only place")
        tool.state = "done"
        tool.seconds = 96
        let last = put()
        return [(12_000, [first]), (3000, [second]), (8000, [last]),
                (500, [.put(.text(id: "c-4", markdown: "Two of the eleven packages have to be installed again after the move. Only `src/icons.ts` uses them."))])]
    }

    // MARK: Ended

    static var endedItems: [RemoteItem] {
        [
            .user(id: "e-1", text: "Which parts of the code depend on the forecast?", images: []),
            call("e-2", "single", [
                .init(kind: "researcher", task: "Trace who calls the forecast code", state: "done", line: "Three files: cli.ts, table.ts and cache.ts")
            ], state: "done", seconds: 34),
            .text(id: "e-3", markdown: "Three files use it. Only the cache would need to change for five days."),
            .user(id: "e-4", text: "Plan the change to the cache, step by step.", images: []),
            call("e-5", "chain", [
                .init(kind: "scout", task: "List what the cache keeps", state: "done", line: "src/cache.ts (lines 5-31): one day for each city"),
                .init(kind: "researcher", task: "Explain how the weather service counts days", state: "failed", line: "It couldn’t start"),
                .init(kind: "scout", task: "Find the tests that need another day", state: "notRun")
            ], state: "error", seconds: 12),
            .text(id: "e-6", markdown: "The second step failed. I’ll look at the cache itself."),
            .user(id: "e-7", text: "Check the cache and its tests.", images: []),
            call("e-8", "parallel", [
                .init(kind: "researcher", task: "Explain how the cache expires", state: "failed", line: "It ended unexpectedly"),
                .init(kind: "scout", task: "Find the tests that touch the cache", state: "stopped", line: "Read src/cache.test.ts")
            ], state: "error", seconds: 21, stopped: true),
            .note(id: "e-9", text: "Stopped.", tone: "info")
        ]
    }

    // MARK: What a stop leaves, the list's line, and one in full

    static func stopped(_ tool: RemoteItem.Tool) -> RemoteItem.Tool {
        var t = tool
        t.state = "error"
        t.stopped = true
        if let from = t.startedAt { t.seconds = Date().timeIntervalSince1970 - from / 1000 }
        if var list = t.subagents?.list {
            for i in list.indices {
                if list[i].state == "running" { list[i].state = "stopped" }
                if list[i].state == "waiting" { list[i].state = "notRun" }
            }
            t.subagents?.list = list
        }
        return t
    }

    static func activity(_ call: RemoteSubagents) -> String {
        if call.mode == "chain" { return "subagent \(SubagentWords.step(call)) of \(call.list.count)" }
        if call.list.count == 1 { return "subagent: \(call.list[0].task)" }
        return "\(call.list.count) subagents, \(call.list.count { !["running", "waiting"].contains($0.state) }) done"
    }

    static func detail(in items: [RemoteItem], _ item: String, _ index: Int) -> RemoteSubagentDetail? {
        guard case .tool(let tool)? = items.first(where: { $0.id == item }), let list = tool.subagents?.list, list.indices.contains(index) else { return nil }
        let one = list[index]
        let task = "\(one.task). Say which files do it, with their line numbers, and whether any of it could be skipped."
        if ["waiting", "notRun"].contains(one.state) { return .init(kind: one.kind, task: task, state: one.state, steps: []) }
        var steps: [RemoteSubagentDetail.Step] = [.init(name: "grep", title: "readFile in src"), .init(name: "read", title: "src/import.ts")]
        // A tool's line is its verb and its subject.
        if ["running", "stopped"].contains(one.state), let line = one.line, let space = line.firstIndex(of: " ") {
            steps.append(.init(name: line[..<space].lowercased(), title: String(line[line.index(after: space)...])))
        }
        var d = RemoteSubagentDetail(kind: one.kind, task: task, state: one.state, steps: one.line == "It couldn’t start" ? [] : steps,
                                     turns: 6, tokens: 18_200, model: model.name)
        switch one.state {
        case "done": d.result = "## Files\n\n\(one.line ?? "")\n\n## Start here\n\n`src/import.ts`: passing the bytes on would skip the second read."
        case "failed": d.reason = one.line == "It couldn’t start" ? "It couldn’t start\n\nThe model could not be loaded." : "It ended unexpectedly\n\nSubagent exited with code 1"
        default: break
        }
        return d
    }
}
