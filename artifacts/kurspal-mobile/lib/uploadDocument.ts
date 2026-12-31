import type { DocumentPickerAsset } from "expo-document-picker";
import { API_BASE_URL } from "@/lib/config";

/** Sends a picked file to the server and returns the text it found in it. */
export async function uploadDocument(
  courseId: number | string,
  file: DocumentPickerAsset,
  title: string,
  headers: Record<string, string>,
): Promise<string> {
  const body = new FormData();
  // React Native's way to send a file: it reads the file from this address itself.
  body.append("file", { uri: file.uri, type: file.mimeType ?? "application/octet-stream", name: file.name } as any);
  body.append("title", title);
  body.append("materialType", "pdf");
  // Must be React Native's own fetch. The one from "expo/fetch", used elsewhere in the app, can't send such a file
  // and stops with "Unsupported FormDataPart implementation" (every upload in 1.0.3 failed on this).
  const resp = await globalThis.fetch(`${API_BASE_URL}/api/courses/${courseId}/materials/upload`, {
    method: "POST",
    headers,
    body,
  });
  const data = (await resp.json().catch(() => ({}))) as { content?: string; error?: string };
  if (!resp.ok || !data.content) throw new Error(data.error ?? "Upload failed");
  return data.content;
}
