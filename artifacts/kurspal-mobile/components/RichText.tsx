import React, { useMemo } from "react";
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import { useColors } from "@/hooks/useColors";
import { parseMarkdown, type Span } from "@/lib/markdown";

/** Shows an AI answer with real headings, bullets and bold instead of raw ## and ** symbols. */
export function RichText({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  const colors = useColors();
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  const strong = { fontFamily: "Inter_700Bold", color: colors.foreground };

  const inline = (spans: Span[]) =>
    spans.map((span, i) =>
      span.bold ? <Text key={i} style={strong}>{span.text}</Text>
      : span.italic ? <Text key={i} style={s.italic}>{span.text}</Text>
      : span.text,
    );

  return (
    <View>
      {blocks.map((block, i) => {
        if (block.type === "gap") return <View key={i} style={s.gap} />;
        if (block.type === "bullet") {
          return (
            <View key={i} style={s.bulletRow}>
              <Text style={[style, { color: colors.primary }]}>•</Text>
              <Text style={[style, s.bulletText]}>{inline(block.spans)}</Text>
            </View>
          );
        }
        return (
          <Text key={i} style={[style, block.type === "heading" && strong]} accessibilityRole={block.type === "heading" ? "header" : undefined}>
            {inline(block.spans)}
          </Text>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  gap: { height: 10 },
  bulletRow: { flexDirection: "row", gap: 8, marginBottom: 3 },
  bulletText: { flex: 1 },
  italic: { fontStyle: "italic" },
});
