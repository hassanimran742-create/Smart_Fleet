import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { Icon, space, Text } from '../../../ui';
import { answeredByWords, type AnsweredByLine as Line } from './answeredBy';

/**
 * b1208 (change 7, contacts §2.14; U-30 line 2): who answered, under the answer chip: "Customer's number · 0300
 * 1234567", "Second number · 0321 7654321", or, amber with the warning icon, "Confirmed by other person: Ali,
 * 0301 2345678". Then always the muted caption of how the answer came ("WhatsApp link", "Text link", "By text
 * reply"); nothing for the order's own link. The words come from `answeredBy.ts`.
 */
export function AnsweredByLine({ line }: { line: Line }) {
  const { t } = useTranslation();
  const words = answeredByWords(line, t);
  return (
    <View style={styles.stack} accessible accessibilityLabel={[words.text, words.via].filter(Boolean).join(', ')}>
      {words.text ? (
        <View style={styles.row}>
          <Icon name={words.icon} size={20} tone={words.tone} />
          <Text tone={words.tone} style={styles.flex}>
            {words.text}
          </Text>
        </View>
      ) : null}
      {words.via ? (
        <Text variant="caption" tone="secondary" style={words.text ? styles.indented : null}>
          {words.via}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 2 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xs },
  flex: { flex: 1 },
  // The caption lines up with the words, past the 20 dp icon.
  indented: { marginStart: 20 + space.xs },
});
