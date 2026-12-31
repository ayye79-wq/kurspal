type Reader = { read(): Promise<{ done: boolean; value?: Uint8Array }> };

/**
 * Reads a streamed AI answer. `onText` gets the whole answer so far each time more arrives; the full answer is
 * returned. Throws the server's message if the AI failed. `onCutOff` runs if the AI hit its length limit.
 *
 * The network can split the stream anywhere, also in the middle of a line, so an unfinished line waits for the rest.
 */
export async function readAiAnswer(body: { getReader(): Reader }, onText: (answer: string) => void, onCutOff?: () => void): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let answer = "";
  let unfinished = "";

  const readLine = (line: string) => {
    if (!line.startsWith("data: ")) return;
    let data: { content?: string; error?: string; cutOff?: boolean };
    try {
      data = JSON.parse(line.slice(6));
    } catch {
      return;
    }
    if (data.error) throw new Error(data.error);
    if (data.cutOff) onCutOff?.();
    if (data.content) {
      answer += data.content;
      onText(answer);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const lines = (unfinished + decoder.decode(value, { stream: true })).split("\n");
    unfinished = lines.pop() ?? "";
    lines.forEach(readLine);
  }
  readLine(unfinished);
  return answer;
}
