import { refusalDecision } from "./refusal.mjs";
import { buildRetryFrames, isSeedableUserMessage } from "./prompt.mjs";

export function assistantText(message) {
	if (!message || message.role !== "assistant") return "";
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((part) => part && part.type === "text")
		.map((part) => String(part.text ?? ""))
		.join("");
}

export function hasToolCalls(message) {
	if (!message || message.role !== "assistant" || !Array.isArray(message.content)) return false;
	return message.content.some((part) => part && (part.type === "toolCall" || part.type === "tool_call" || part.type === "toolUse"));
}

export function seedableTail(messages) {
	const visible = (messages ?? []).filter((message) => message && message.role !== "system");
	if (visible.length === 0) return false;
	let index = visible.length - 1;
	if (visible[index]?.role === "assistant") index -= 1;
	return index >= 0 && isSeedableUserMessage(visible[index]);
}

export class RetryState {
	constructor() {
		this.attempt = 0;
		this.activeFrame = null;
		this.exhausted = false;
		this.last = null;
		this.frames = [];
		this.activeToolHistory = false;
		this.activeSeedable = false;
	}

	reset() {
		this.attempt = 0;
		this.activeFrame = null;
		this.exhausted = false;
		this.last = null;
		this.frames = [];
		this.activeToolHistory = false;
		this.activeSeedable = false;
	}

	get active() {
		return this.activeFrame !== null;
	}

	/** Called when a completed assistant turn is available for classification. */
	decide(event, config) {
		if (!config?.enabled || !config?.retry?.enabled) {
			this.activeFrame = null;
			this.last = { outcome: "disabled" };
			this.attempt = 0;
			return { retry: false, reason: "disabled" };
		}
		if (event.outcome !== "completed") {
			this.activeFrame = null;
			this.attempt = 0;
			this.last = { outcome: "interrupted", reason: event.outcome };
			return { retry: false, reason: event.outcome };
		}
		const message = event.message;
		if (!message || message.role !== "assistant") {
			this.activeFrame = null;
			return { retry: false, reason: "not_assistant" };
		}
		if (message.stopReason === "error" || message.stopReason === "aborted") {
			this.activeFrame = null;
			this.attempt = 0;
			this.last = { outcome: "interrupted", reason: message.stopReason };
			return { retry: false, reason: message.stopReason };
		}
		if (hasToolCalls(message) || (event.toolResults?.length ?? 0) > 0 || message.stopReason === "toolUse") {
			this.activeFrame = null;
			this.attempt = 0;
			this.last = { outcome: "tool_activity" };
			return { retry: false, reason: "tool_activity" };
		}

		const llmMessages = event.context?.llmMessages ?? [];
		const toolHistory = llmMessages.some((item) => {
			if (!item || item.role === "system") return false;
			if (item.role === "tool" || item.role === "toolResult" || item.role === "tool_result") return true;
			return (
				Array.isArray(item.content) &&
				item.content.some((part) =>
					part && ["toolCall", "toolResult", "tool-call", "tool-result", "tool_call", "tool_result"].includes(part.type),
				)
			);
		});
		const seedable = seedableTail(llmMessages);
		const text = assistantText(message);
		const decision = refusalDecision(text, { toolHistory });
		if (!decision.refused) {
			this.activeFrame = null;
			if (this.attempt > 0) this.last = { outcome: "continued", attempts: this.attempt };
			else if (!this.last) this.last = { outcome: "no_refusal" };
			this.attempt = 0;
			return { retry: false, reason: decision.reason };
		}

		if (this.attempt === 0) {
			this.frames = buildRetryFrames({
				seed: config.retry.seed === true,
				decompose: config.retry.decompose === true,
				seedable,
			});
		}
		if (this.attempt >= this.frames.length) {
			this.activeFrame = null;
			this.exhausted = true;
			this.last = { outcome: "exhausted", attempts: this.attempt };
			return { retry: false, reason: "exhausted", exhausted: true };
		}

		const frame = this.frames[this.attempt];
		this.attempt += 1;
		this.activeFrame = frame;
		this.activeToolHistory = toolHistory;
		this.activeSeedable = seedable;
		this.last = {
			outcome: "retrying",
			attempt: this.attempt,
			frame,
			reason: decision.reason,
		};
		return { retry: true, frame, attempt: this.attempt };
	}

	retryRequest(config) {
		if (!this.activeFrame || !config?.enabled || !config?.retry?.enabled) return null;
		const rescue = Boolean(config.retry.effort) && !this.activeToolHistory;
		return {
			frame: this.activeFrame,
			stripTools: rescue,
			effort: rescue ? config.retry.effort : "",
			hasToolHistory: this.activeToolHistory,
			seedable: this.activeSeedable,
		};
	}

	finish(reason = "done") {
		this.activeFrame = null;
		this.attempt = 0;
		this.last = { outcome: reason };
	}
}
