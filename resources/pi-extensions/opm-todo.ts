// opm-todo: a `todo` tool the model keeps for multi-step tasks; the Activity tab shows the latest list.
// Adapted from Pi's example extensions/todo.ts (MIT, @earendil-works/pi-coding-agent), without its TUI parts
// (`/todos`, ui.custom, renderCall/renderResult), which the app can't show. Contract in ARCHITECTURE.md.
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

export interface Todo {
  id: number;
  text: string;
  done: boolean;
}

/** Every result's `details`: the contract the Activity tab reads. */
export interface TodoDetails {
  action: "list" | "add" | "toggle" | "clear";
  todos: Todo[];
  nextId: number;
  error?: string;
}

export const DESCRIPTION =
  "Keep a todo list for the current task. For any task with three or more steps, add each step first, then " +
  "toggle an item (by id) as soon as you finish it, so you and the user can see what is done and what is left. " +
  "Don't make a list for a one-step request. Actions: list, add (text), toggle (id), clear.";

export default function opmTodo(pi: ExtensionAPI): void {
  // In-memory state, rebuilt from the session's earlier results on load.
  let todos: Todo[] = [];
  let nextId = 1;

  const reconstructState = (ctx: ExtensionContext): void => {
    todos = [];
    nextId = 1;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "message") continue;
      const msg = entry.message;
      if (msg.role !== "toolResult" || msg.toolName !== "todo") continue;
      const details = msg.details as TodoDetails | undefined;
      if (details) {
        todos = details.todos.map((t) => ({ ...t }));
        nextId = details.nextId;
      }
    }
  };

  pi.on("session_start", async (_event, ctx) => reconstructState(ctx));
  pi.on("session_tree", async (_event, ctx) => reconstructState(ctx));

  const result = (
    text: string,
    action: TodoDetails["action"],
    error?: string,
  ): { content: { type: "text"; text: string }[]; details: TodoDetails } => ({
    content: [{ type: "text", text }],
    details: {
      action,
      todos: todos.map((t) => ({ ...t })),
      nextId,
      ...(error ? { error } : {}),
    },
  });

  pi.registerTool({
    name: "todo",
    label: "Todo",
    description: DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "add", "toggle", "clear"] },
        text: { type: "string", description: "Todo text (for add)" },
        id: { type: "number", description: "Todo ID (for toggle)" },
      },
      required: ["action"],
      additionalProperties: false,
    } as const,
    async execute(_toolCallId, p) {
      switch (p.action) {
        case "list":
          return result(
            todos.length
              ? todos
                  .map((t) => `[${t.done ? "x" : " "}] #${t.id}: ${t.text}`)
                  .join("\n")
              : "No todos",
            "list",
          );
        case "add": {
          if (!p.text)
            return result(
              "Error: text required for add",
              "add",
              "text required",
            );
          const todo: Todo = { id: nextId++, text: p.text, done: false };
          todos.push(todo);
          return result(`Added todo #${todo.id}: ${todo.text}`, "add");
        }
        case "toggle": {
          if (p.id === undefined)
            return result(
              "Error: id required for toggle",
              "toggle",
              "id required",
            );
          const todo = todos.find((t) => t.id === p.id);
          if (!todo)
            return result(
              `Todo #${p.id} not found`,
              "toggle",
              `#${p.id} not found`,
            );
          todo.done = !todo.done;
          return result(
            `Todo #${todo.id} ${todo.done ? "completed" : "uncompleted"}`,
            "toggle",
          );
        }
        case "clear": {
          const count = todos.length;
          todos = [];
          nextId = 1;
          return result(`Cleared ${count} todos`, "clear");
        }
        default:
          return result(
            `Unknown action: ${p.action}`,
            "list",
            `unknown action: ${p.action}`,
          );
      }
    },
  });
}
