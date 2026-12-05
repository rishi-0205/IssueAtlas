import { useState, type FormEvent } from "react";
import { getToolPartState } from "@cloudflare/ai-chat/react";
import { getToolName, isToolUIPart, type UIMessage } from "ai";
import { Loader2, Send, Trash2, Wrench } from "lucide-react";

interface ChatPanelProps {
  messages: UIMessage[];
  status: string;
  isStreaming: boolean;
  onSendMessage: (text: string) => Promise<void>;
  onClearHistory: () => void;
}

export function ChatPanel({
  messages,
  status,
  isStreaming,
  onSendMessage,
  onClearHistory
}: ChatPanelProps) {
  const [input, setInput] = useState("");

  const isBusy = status === "submitted" || status === "streaming" || isStreaming;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    setInput("");
    await onSendMessage(trimmed);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Agent Chat (SQLite Persistent)
        </span>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={onClearHistory}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
          >
            <Trash2 className="h-3 w-3" />
            Clear
          </button>
        )}
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.length === 0 ? (
          <div className="rounded-lg border border-slate-800/80 bg-slate-900/40 p-3 text-xs leading-relaxed text-slate-400">
            Ask IssueAtlas in chat to load a repo URL, investigate an issue number (e.g.{" "}
            <span className="font-mono text-slate-200">"Investigate #123"</span>), or ask
            follow-up questions about past investigations stored in SQLite.
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === "user";
            return (
              <div
                key={msg.id}
                className={`flex flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-sm ${
                  isUser
                    ? "ml-6 border-amber-500/30 bg-amber-500/10 text-slate-100"
                    : "mr-4 border-slate-800 bg-slate-900/80 text-slate-200"
                }`}
              >
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {isUser ? "Developer" : "IssueAtlas"}
                </div>

                {msg.parts.map((part, idx) => {
                  if (part.type === "text") {
                    return (
                      <div
                        key={idx}
                        className="whitespace-pre-wrap text-xs leading-relaxed text-slate-100"
                      >
                        {part.text}
                      </div>
                    );
                  }

                  if (isToolUIPart(part)) {
                    const toolName = getToolName(part);
                    const partState = getToolPartState(part);
                    return (
                      <div
                        key={idx}
                        className="inline-flex w-fit items-center gap-1.5 rounded border border-slate-700 bg-slate-950/70 px-2 py-1 font-mono text-[11px] text-slate-300"
                      >
                        {partState === "loading" || partState === "streaming" ? (
                          <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
                        ) : (
                          <Wrench className="h-3 w-3 text-emerald-400" />
                        )}
                        <span>{toolName}</span>
                        <span className="text-slate-500">({partState})</span>
                      </div>
                    );
                  }

                  return null;
                })}
              </div>
            );
          })
        )}

        {isBusy && (
          <div className="inline-flex items-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
            Thinking with Llama 3.3...
          </div>
        )}
      </div>

      <form
        onSubmit={handleSubmit}
        className="flex gap-2 border-t border-slate-800/80 bg-slate-950/80 p-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Paste a repo URL or ask a follow-up question..."
          aria-label="Chat message input"
          disabled={isBusy}
          className="min-w-0 flex-1 rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/40 disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={isBusy || !input.trim()}
          aria-label="Send message"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-100 px-3.5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" />
          Send
        </button>
      </form>
    </div>
  );
}
