import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import opmTodo, { DESCRIPTION, type TodoDetails } from "./opm-todo";

type Result = {
  content: { type: "text"; text: string }[];
  details: TodoDetails;
};
type Handler = (event: unknown, ctx: unknown) => Promise<void>;

/** Loads the extension against a fake ExtensionAPI; `branch` is what ctx.sessionManager.getBranch() returns. */
function load(): {
  tool: { name: string; description: string; parameters: unknown };
  run: (params: Record<string, unknown>) => Promise<Result>;
  emit: (
    event: "session_start" | "session_tree",
    branch: unknown[],
  ) => Promise<void>;
} {
  let tool:
    | {
        name: string;
        description: string;
        parameters: unknown;
        execute: (...a: unknown[]) => Promise<Result>;
      }
    | undefined;
  const handlers: Record<string, Handler> = {};
  const pi = {
    registerTool: (t: typeof tool) => (tool = t),
    on: (name: string, h: Handler) => (handlers[name] = h),
  };
  opmTodo(pi as unknown as ExtensionAPI);
  if (!tool) throw new Error("no tool registered");
  const t = tool;
  return {
    tool: t,
    run: (params) => t.execute("call", params, undefined, undefined, {}),
    emit: (event, branch) =>
      handlers[event](
        { type: event },
        { sessionManager: { getBranch: () => branch } },
      ),
  };
}

const result = (toolName: string, details: unknown): unknown => ({
  type: "message",
  message: {
    role: "toolResult",
    toolName,
    toolCallId: "x",
    content: [],
    details,
    isError: false,
    timestamp: 0,
  },
});

describe("opm-todo", () => {
  it("registers a todo tool whose description says when to use it", () => {
    const { tool } = load();
    expect(tool.name).toBe("todo");
    expect(DESCRIPTION).toMatch(/three or more steps/);
    expect(DESCRIPTION).toMatch(/toggle/);
    expect(DESCRIPTION).toMatch(/one-step/);
    expect(tool.parameters).toMatchObject({ required: ["action"] });
  });

  it("add, toggle, list and clear return the contract details", async () => {
    const { run } = load();
    expect(
      (await run({ action: "add", text: "Read the README" })).details,
    ).toEqual({
      action: "add",
      todos: [{ id: 1, text: "Read the README", done: false }],
      nextId: 2,
    });
    await run({ action: "add", text: "Run the tests" });
    const toggled = await run({ action: "toggle", id: 1 });
    expect(toggled.content[0].text).toBe("Todo #1 completed");
    expect(toggled.details).toEqual({
      action: "toggle",
      todos: [
        { id: 1, text: "Read the README", done: true },
        { id: 2, text: "Run the tests", done: false },
      ],
      nextId: 3,
    });
    const listed = await run({ action: "list" });
    expect(listed.content[0].text).toBe(
      "[x] #1: Read the README\n[ ] #2: Run the tests",
    );
    expect(listed.details).toEqual({ ...toggled.details, action: "list" });
    const cleared = await run({ action: "clear" });
    expect(cleared.content[0].text).toBe("Cleared 2 todos");
    expect(cleared.details).toEqual({ action: "clear", todos: [], nextId: 1 });
    expect((await run({ action: "list" })).content[0].text).toBe("No todos");
  });

  it("an earlier result keeps its list when a later call changes an item", async () => {
    const { run } = load();
    const added = await run({ action: "add", text: "a" });
    await run({ action: "toggle", id: 1 });
    expect(added.details.todos[0].done).toBe(false);
  });

  it("errors go in details.error and leave the list unchanged", async () => {
    const { run } = load();
    await run({ action: "add", text: "a" });
    const unknown = await run({ action: "toggle", id: 9 });
    expect(unknown.content[0].text).toBe("Todo #9 not found");
    expect(unknown.details).toEqual({
      action: "toggle",
      todos: [{ id: 1, text: "a", done: false }],
      nextId: 2,
      error: "#9 not found",
    });
    expect((await run({ action: "toggle" })).details.error).toBe("id required");
    expect((await run({ action: "add" })).details.error).toBe("text required");
    expect((await run({ action: "nope" })).details.error).toBe(
      "unknown action: nope",
    );
  });

  it("rebuilds state from the latest todo result on session_start and session_tree", async () => {
    const { run, emit } = load();
    await run({ action: "add", text: "stale" });
    await emit("session_start", [
      { type: "model_change" },
      result("todo", {
        action: "add",
        todos: [{ id: 1, text: "one", done: false }],
        nextId: 2,
      }),
      result("read", { action: "add", todos: [], nextId: 99 }),
      result("todo", {
        action: "toggle",
        todos: [
          { id: 1, text: "one", done: true },
          { id: 2, text: "two", done: false },
        ],
        nextId: 3,
      }),
    ]);
    expect((await run({ action: "list" })).content[0].text).toBe(
      "[x] #1: one\n[ ] #2: two",
    );
    expect(
      (await run({ action: "add", text: "three" })).details.todos.at(-1),
    ).toEqual({ id: 3, text: "three", done: false });

    await emit("session_tree", [
      result("todo", {
        action: "add",
        todos: [{ id: 4, text: "other", done: false }],
        nextId: 5,
      }),
    ]);
    expect((await run({ action: "list" })).content[0].text).toBe(
      "[ ] #4: other",
    );

    await emit("session_start", []); // a new session starts empty
    expect((await run({ action: "list" })).content[0].text).toBe("No todos");
    expect((await run({ action: "add", text: "x" })).details.nextId).toBe(2);
  });
});
