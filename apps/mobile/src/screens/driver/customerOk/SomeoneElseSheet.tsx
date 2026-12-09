import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, View } from 'react-native';
import { normalizePkPhone } from '@smartfleet/shared-utils';
import { isNetworkError, toApiError, toUserMessage } from '../../../api/errors';
import {
  ActionLine,
  Button,
  ChoiceChips,
  Field,
  PhoneField,
  SheetFrame,
  Text,
  layout,
  space,
  type ChoiceChipOption,
} from '../../../ui';
import { SOMEONE_QUICK, someoneElseErrorPlace, someoneElseProblems, type SomeoneQuick } from './recipientRows';

/** A saved person's name: at most 80 characters (`confirmationRecipientSchema` NEW). */
const NAME_MAX = 80;

export interface SomeoneElseSheetProps {
  visible: boolean;
  /**
   * Saves the person (`POST …/recipients` NEW) and closes the sheet. Rejects with the refusal to show: a number the
   * server refuses under the number, anything else above the button.
   */
  onSave: (person: { name: string; phone: string }) => Promise<void>;
  /** "Go back": this sheet closes, then "Send to" opens again. */
  onBack: () => void;
  onClose: () => void;
}

/**
 * b1208 (contacts §2.15; BUILD_SPEC §5.1): "Someone else", who gets the link when it isn't the customer's number:
 * four chips that fill the name in one tap (Family · Neighbour · Guard · Worker; typing unselects them), the name,
 * the mobile number (+92 fixed, the phone pad), [Use this number] and [Go back]. Nothing is sent: the person is
 * saved on the customer and becomes the one the link goes to. A wrong number or a staff number shows under the
 * number; no name: "Write a name or tap one."; no answer: "Not sent. Tap again." above the button.
 */
export function SomeoneElseSheet({ visible, onSave, onBack, onClose }: SomeoneElseSheetProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [quick, setQuick] = useState<SomeoneQuick | ''>('');
  const [phone, setPhone] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [lineError, setLineError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Each opening starts empty.
  useEffect(() => {
    if (visible) return;
    setName('');
    setQuick('');
    setPhone('');
    setNameError(null);
    setPhoneError(null);
    setLineError(null);
    setBusy(false);
  }, [visible]);

  const quickOptions: ChoiceChipOption<SomeoneQuick>[] = SOMEONE_QUICK.map((value) => ({
    value,
    label: t(`driver.ok.someone.quick.${value}`),
  }));

  const save = async () => {
    if (busy) return;
    const problems = someoneElseProblems(name, phone);
    setNameError(problems.name ? t('driver.ok.someone.nameRequired') : null);
    setPhoneError(problems.phone ? t('errors.CLIENT_PHONE_INVALID') : null);
    setLineError(null);
    if (problems.name || problems.phone) return;
    setBusy(true);
    try {
      await onSave({ name: name.trim(), phone: normalizePkPhone(phone) ?? phone });
      if (mounted.current) setBusy(false);
    } catch (thrown) {
      if (!mounted.current) return;
      setBusy(false);
      const error = toApiError(thrown);
      if (!isNetworkError(error) && someoneElseErrorPlace(String(error.code)) === 'PHONE') setPhoneError(toUserMessage(error, t));
      else setLineError(error);
    }
  };

  return (
    <SheetFrame visible={visible} onClose={onClose} busy={busy} testID="driver.sheet.someoneElse">
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text variant="title">{t('driver.ok.someone.title')}</Text>
        <ChoiceChips
          options={quickOptions}
          value={quick}
          onChange={(value) => {
            if (!value) return;
            setQuick(value);
            setName(t(`driver.ok.someone.quick.${value}`));
            setNameError(null);
          }}
          columns={2}
          accessibilityLabel={t('driver.ok.someone.name')}
        />
        <Field
          label={t('driver.ok.someone.name')}
          value={name}
          onChangeText={(text) => {
            setName(text);
            setQuick('');
            if (text.trim()) setNameError(null);
          }}
          autoCapitalize="words"
          maxLength={NAME_MAX}
          editable={!busy}
          error={nameError}
          testID="driver.sheet.someoneElse.name"
        />
        <PhoneField
          label={t('driver.ok.someone.mobile')}
          value={phone}
          onChangeText={(text) => {
            setPhone(text);
            setPhoneError(null);
          }}
          editable={!busy}
          error={phoneError}
          returnKeyType="done"
          testID="driver.sheet.someoneElse.mobile"
        />
      </ScrollView>
      <View style={styles.pinned}>
        <ActionLine error={lineError} />
        <Button
          label={t('driver.ok.someone.use')}
          loadingLabel={t('driver.ok.someone.saving')}
          loading={busy}
          onPress={() => void save()}
          size="lg"
          testID="driver.sheet.someoneElse.use"
        />
        <Button
          label={t('driver.ok.someone.back')}
          onPress={onBack}
          variant="secondary"
          size="lg"
          disabled={busy}
          testID="driver.sheet.someoneElse.back"
        />
      </View>
    </SheetFrame>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: layout.gutter, paddingBottom: space.md, gap: space.md },
  pinned: { flexShrink: 0, gap: space.sm, paddingHorizontal: layout.gutter, paddingTop: space.sm },
});
