export interface SseEvent {
  event: string;
  data: string;
}

/**
 * 增量 SSE 解析器（D-023）：按行累积 `event:` / `data:` 字段，空行触发事件；
 * 支持跨分片、`\r\n` 与多行 `data:`（按 `\n` 连接）；注释行（`:` 开头）与 `id`/`retry` 忽略。
 */
export class SseParser {
  private buffer = '';
  private eventName = '';
  private dataLines: string[] = [];

  push(chunk: string): SseEvent[] {
    if (chunk.length === 0) return [];
    this.buffer += chunk;
    const events: SseEvent[] = [];
    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = this.stripCarriageReturn(this.buffer.slice(0, newlineIndex));
      this.buffer = this.buffer.slice(newlineIndex + 1);
      const event = this.processLine(line);
      if (event) events.push(event);
      newlineIndex = this.buffer.indexOf('\n');
    }
    return events;
  }

  /** 结束输入：冲刷残留的半行与未以空行终止的字段（宽松处理，避免丢失末条事件）。 */
  end(): SseEvent[] {
    const events: SseEvent[] = [];
    if (this.buffer.length > 0) {
      const line = this.stripCarriageReturn(this.buffer);
      this.buffer = '';
      const event = this.processLine(line);
      if (event) events.push(event);
    }
    const last = this.flush();
    if (last) events.push(last);
    return events;
  }

  private stripCarriageReturn(line: string): string {
    return line.endsWith('\r') ? line.slice(0, -1) : line;
  }

  private processLine(line: string): SseEvent | null {
    if (line === '') return this.flush();
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.eventName = value;
    else if (field === 'data') this.dataLines.push(value);
    return null;
  }

  private flush(): SseEvent | null {
    if (this.dataLines.length === 0 && this.eventName === '') return null;
    const event: SseEvent = { event: this.eventName || 'message', data: this.dataLines.join('\n') };
    this.eventName = '';
    this.dataLines = [];
    return event;
  }
}
