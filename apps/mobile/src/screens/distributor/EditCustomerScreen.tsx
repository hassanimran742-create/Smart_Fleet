import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ClientContactDto, ClientUpdateResult } from '@smartfleet/shared-types';
import { normalizePkPhone } from '@smartfleet/shared-utils';
import { fieldErrorsOf, toApiError, toUserMessage, type ApiError } from '../../api/errors';
import { qk } from '../../api/keys';
import {
  ActionLine,
  AddMore,
  Button,
  Card,
  colors,
  EmptyState,
  ErrorBanner,
  Field,
  FirstLoadState,
  Icon,
  ListRow,
  PhoneField,
  phoneFieldText,
  Screen,
  SkeletonCard,
  SkeletonList,
  space,
  StatusChip,
  Text,
  useToast,
} from '../../ui';
import { removeClientContact, updateClient, type ClientUpdateBody } from './shared/api';
import { RowIconButton } from './shared/CallButton';
import { contactChip, contactLine, isSecondPhoneRefusal, secondPhoneChange } from './shared/customerModel';
import { defaultAddress } from './shared/format';
import { shopKeys } from './shared/keys';
import { useFormGuard, useShopNavigation, useShopRoute } from './shared/navigation';
import { useClientContacts, useClients } from './shared/queries';

const NAME_MAX = 80;
const NOTES_MAX = 200;

/**
 * [Inc 2] S15b Edit customer (UX_MOBILE §7.3; Inc 2/3 spec §2.8): Add customer step 1 in edit mode, to
 * correct a number (or the name or note). Name, the +92 mobile field, the note (or "+ Add note"), and
 * the address read-only with "New address? Use New order." (addresses are add-only). "Save customer"
 * sends only what changed (`PATCH /clients/:id`), shows "Customer saved" and goes back. "Leave without
 * saving?" after a change.
 *
 * b1208 (change 7, contacts §2.14): reached from Customers (the edit button) and from the answer card's
 * "Fix it". After the mobile number, the "Second number" ("+ Add second number" when there is none; emptied
 * and saved, it is removed). Then "Other people", the people a driver sent the link to (only when there are
 * any): their number and who added them, their last answer or the danger "Staff number", and × to remove one
 * at once ("Ali removed"). The footer stays the one main button, "Save customer". A fixed number needs no new
 * link: every send resolves the customer's number as it is then.
 */
export function EditCustomerScreen() {
  const { t } = useTranslation();
  const navigation = useShopNavigation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { params } = useShopRoute<'EditCustomer'>();
  const clients = useClients();
  const client = clients.data?.find((row) => row.id === params.clientId) ?? null;

  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [second, setSecond] = useState('');
  const [secondError, setSecondError] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [loaded, setLoaded] = useState(false);

  // The form starts from the customer as saved, once.
  useEffect(() => {
    if (!client || loaded) return;
    setName(client.name);
    setPhone(phoneFieldText(client.phone));
    setSecond(client.secondPhone ? phoneFieldText(client.secondPhone) : '');
    setNotes(client.notes ?? '');
    setLoaded(true);
  }, [client, loaded]);

  const trimmedName = name.trim();
  const trimmedNotes = notes.trim();
  const e164 = normalizePkPhone(phone);
  const secondChange = secondPhoneChange(client?.secondPhone, second, e164);
  const changes = useMemo<ClientUpdateBody>(() => {
    if (!client) return {};
    const body: ClientUpdateBody = {};
    if (trimmedName !== client.name) body.name = trimmedName;
    if (phoneFieldText(phone) !== phoneFieldText(client.phone)) body.phone = e164 ?? phone;
    if (trimmedNotes !== (client.notes ?? '').trim()) body.notes = trimmedNotes;
    if (secondChange.value !== undefined) body.secondPhone = secondChange.value;
    return body;
  }, [client, trimmedName, phone, e164, trimmedNotes, secondChange.value]);
  const secondEdited = !!client && phoneFieldText(second) !== (client.secondPhone ? phoneFieldText(client.secondPhone) : '');
  const dirty = loaded && (Object.keys(changes).length > 0 || secondEdited);
  const guard = useFormGuard(dirty);

  const save = useMutation<ClientUpdateResult, ApiError, ClientUpdateBody>({
    mutationFn: (body) => updateClient(params.clientId, body),
    onSuccess: async () => {
      toast.show({ message: t('customers.edit.saved'), tone: 'success' });
      guard.release();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.clients }),
        // The orders show the customer's name and number, and the answer card reads the number (line 8).
        queryClient.invalidateQueries({ queryKey: qk.orders.all }),
      ]);
      navigation.goBack();
    },
    onError: (error) => {
      if (error.code === 'CLIENT_PHONE_EXISTS') {
        const found = (error.details as { name?: unknown }).name;
        setPhoneError(typeof found === 'string' ? t('customers.add.phoneExists', { name: found }) : toUserMessage(error, t));
      } else if (error.code === 'CLIENT_PHONE_INVALID') {
        setPhoneError(toUserMessage(error, t));
      } else if (isSecondPhoneRefusal(error)) {
        setSecondError(toUserMessage(error, t));
      }
    },
  });

  const serverFields = save.error ? fieldErrorsOf(save.error, t) : {};
  const lineError =
    save.error &&
    !['CLIENT_PHONE_EXISTS', 'CLIENT_PHONE_INVALID'].includes(save.error.code) &&
    !isSecondPhoneRefusal(save.error) &&
    !(save.error.code === 'VALIDATION_FAILED' && Object.keys(serverFields).length > 0)
      ? save.error
      : null;

  // The button stays enabled and says what is missing when pressed (UX_PRINCIPLES §7.3).
  const submit = () => {
    const nameOk = trimmedName.length > 0;
    setNameError(nameOk ? null : t('customers.add.nameRequired'));
    if (!e164) setPhoneError(t('errors.CLIENT_PHONE_INVALID'));
    if (secondChange.problem) setSecondError(t(`validation.${secondChange.problem}`));
    if (!nameOk || !e164 || secondChange.problem || save.isPending) return;
    save.mutate(changes);
  };

  const footer = (
    <>
      <ActionLine error={lineError} />
      <Button
        label={t('customers.edit.save')}
        onPress={submit}
        size="lg"
        loading={save.isPending}
        loadingLabel={t('customers.edit.saving')}
        disabled={!client}
      />
    </>
  );

  if (!client) {
    return (
      <Screen footer={footer}>
        {clients.data ? (
          <EmptyState icon="customer" title={t('errors.CLIENT_NOT_FOUND')} />
        ) : (
          <FirstLoadState
            error={clients.error}
            isError={clients.isError}
            skeleton={<SkeletonCard lines={3} />}
            onRetry={() => void clients.refetch()}
          />
        )}
      </Screen>
    );
  }

  const address = defaultAddress(client);
  return (
    <Screen footer={footer}>
      <View style={styles.stack}>
        <Field
          label={t('customers.add.name')}
          value={name}
          onChangeText={(value) => {
            setName(value);
            if (nameError && value.trim()) setNameError(null);
          }}
          error={nameError ?? serverFields.name}
          autoCapitalize="words"
          autoComplete="name"
          maxLength={NAME_MAX}
          returnKeyType="next"
        />
        <PhoneField
          label={t('customers.add.mobile')}
          value={phone}
          onChangeText={(value) => {
            setPhone(value);
            if (phoneError) setPhoneError(null);
          }}
          onBlur={(value) => {
            if (!value && phone.trim()) setPhoneError(t('errors.CLIENT_PHONE_INVALID'));
          }}
          error={phoneError ?? serverFields.phone}
        />
        <AddMore label={t('customers.second.add')} open={!!(client.secondPhone || secondError || serverFields.secondPhone)}>
          <PhoneField
            label={t('customers.second.label')}
            value={second}
            onChangeText={(value) => {
              setSecond(value);
              if (secondError) setSecondError(null);
            }}
            error={secondError ?? serverFields.secondPhone}
          />
        </AddMore>
        <AddMore label={t('customers.edit.addNote')} open={!!(client.notes?.trim() || serverFields.notes)}>
          <Field
            label={t('customers.add.notes')}
            value={notes}
            onChangeText={setNotes}
            multiline
            maxLength={NOTES_MAX}
            error={serverFields.notes}
          />
        </AddMore>
        {address ? (
          <View style={styles.address} accessible>
            <Icon name="map" size={24} tone="secondary" />
            <View style={styles.flex}>
              <Text>{address.label}</Text>
              <Text variant="caption" tone="secondary">
                {t('customers.edit.addressNote')}
              </Text>
            </View>
          </View>
        ) : null}
        <OtherPeople clientId={client.id} />
      </View>
    </Screen>
  );
}

/**
 * b1208 (change 7, contacts §2.14) "Other people": shown only when there are any. Loading is a skeleton row; a
 * failure says "Couldn't load other people." with Try again. × removes one at once (not money, and a driver can
 * add the person again) with the toast "Ali removed"; a removal that fails says so on its row.
 */
function OtherPeople({ clientId }: { clientId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const contacts = useClientContacts(clientId);
  const [removing, setRemoving] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; error: unknown } | null>(null);

  const remove = async (contact: ClientContactDto) => {
    if (removing) return;
    setRemoving(contact.id);
    setFailed(null);
    try {
      const left = await removeClientContact(clientId, contact.id);
      queryClient.setQueryData(shopKeys.clientContacts(clientId), left);
      toast.show({ message: t('customers.others.removed', { name: contact.name }), tone: 'success' });
    } catch (thrown) {
      setFailed({ id: contact.id, error: toApiError(thrown) });
    } finally {
      setRemoving(null);
    }
  };

  if (!contacts.data) {
    if (contacts.isError) return <ErrorBanner error={t('customers.others.loadError')} onRetry={() => void contacts.refetch()} />;
    return <SkeletonList rows={1} />;
  }
  if (contacts.data.length === 0) return null;

  return (
    <View style={styles.others}>
      <Text variant="label" tone="secondary" accessibilityRole="header">
        {t('customers.others.title')}
      </Text>
      <Card padding={0}>
        {contacts.data.map((contact, index) => {
          const chip = contactChip(contact);
          return (
            <View key={contact.id}>
              {index > 0 ? <View style={styles.divider} /> : null}
              <ListRow
                title={contact.name}
                subtitle={contactLine(contact, t)}
                below={
                  chip?.kind === 'staff' ? (
                    <StatusChip tone="danger" icon="error" label={t('customers.others.staff')} />
                  ) : chip?.kind === 'answer' ? (
                    <StatusChip kind="answer" value={chip.value} />
                  ) : undefined
                }
                trailing={
                  <RowIconButton
                    icon="close"
                    look="plain"
                    label={t('customers.others.remove', { name: contact.name })}
                    onPress={() => void remove(contact)}
                    disabled={removing !== null}
                  />
                }
              />
              {failed?.id === contact.id ? <ActionLine error={failed.error} style={styles.rowError} /> : null}
            </View>
          );
        })}
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
  flex: { flex: 1 },
  address: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingVertical: space.sm },
  others: { gap: space.sm },
  divider: { height: 1, backgroundColor: colors.border },
  rowError: { paddingHorizontal: space.lg, paddingBottom: space.sm, backgroundColor: colors.surface },
});
