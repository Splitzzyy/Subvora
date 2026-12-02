import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { subscriptionsApi } from '@/api';
import { useLoader } from '@/lib/hooks';
import { asyncState } from '@/lib/loading';
import {
  CYCLE_LABEL, formatDayDate, formatLongDate, formatMoney, relativeDays, reminderDate, statusText, todayDateOnly, UNCATEGORISED, type BillingCycle,
} from '@/lib/logic';
import { useSubscriptionActions } from '@/lib/subscriptionActions';
import { shape, space, useTheme } from '@/theme';
import { Banner, Button, Card, Icon, IconButton, ListItem, Pill, positionOf, Text, type IconName } from '@/ui';
import { Screen } from '@/ui/layout';
import { Logo } from '@/ui/logo';
import { ActionSheet, pickDate, type SheetAction } from '@/ui/sheets';
import { AsyncView, FormSkeleton } from '@/ui/states';

const PER: Record<BillingCycle, string> = { Weekly: '/ week', Monthly: '/ month', Quarterly: '/ quarter', Yearly: '/ year', OneTime: 'one-time' };

/**
 * Read-only details (#276): what it costs here and in the home currency, when it charges and
 * reminds, how it is paid. Editing is a deliberate step (the pencil), so checking a date can never
 * change a price. The main button follows the status: Mark as paid while it bills, Keep it / I
 * cancelled it for a trial, Reactivate once inactive. Cancelling and Delete sit in the menu.
 */
export default function SubscriptionDetails() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors, category } = useTheme();
  const fetcher = useCallback(() => subscriptionsApi.get(id), [id]);
  const { data: sub, loading, error, errorStatus, reload } = useLoader(fetcher);
  const actions = useSubscriptionActions();
  const [menu, setMenu] = useState(false);

  const today = todayDateOnly();
  const status = sub ? statusText(sub, today) : null;
  const identity = category(sub?.categoryName);
  const edit = () => router.push(`/subscription/edit/${id}`);
  const trial = status?.status === 'trial' || status?.status === 'trialEnded';
  const inactive = status?.status === 'inactive';
  // Said in the price card, at the top, rather than as one orange row among five.
  const alert = status && (status.status === 'overdue' || status.status === 'trialEnded') ? status.long : null;
  const remindOn = sub ? reminderDate(sub.nextBillingDate, sub.alertDaysAdvance) : today;

  const facts: { icon: IconName; label: string; value: string }[] = sub && status ? [
    // An inactive plan has no next charge (its old date would read as one that is owed); an
    // overdue charge or ended trial already says its date in the price card.
    ...(inactive || alert ? [] : [{
      icon: 'calendar-refresh-outline' as const,
      label: sub.cycleCadence === 'OneTime' ? 'Due' : trial ? 'Trial ends' : 'Next charge',
      value: `${formatDayDate(sub.nextBillingDate, today)} · ${relativeDays(sub.nextBillingDate, today)}`,
    }]),
    // A reminder that has already gone off is not information; the next one follows mark-paid.
    ...(!inactive && remindOn >= today ? [{
      icon: 'bell-outline' as const,
      label: 'Reminder',
      value: `${sub.alertDaysAdvance === 0 ? 'On the day' : `${sub.alertDaysAdvance} ${sub.alertDaysAdvance === 1 ? 'day' : 'days'} before`} · ${formatDayDate(remindOn, today)}`,
    }] : []),
    { icon: 'credit-card-outline', label: 'Paid with', value: sub.paymentSourceLabel ?? 'Not set' },
    { icon: 'calendar-start', label: 'Started on', value: formatLongDate(sub.purchaseDate) },
    // The date of the charge settled, which is ahead of today when it was paid early.
    {
      icon: 'check-circle-outline', label: 'Last charge paid',
      value: sub.lastPaidDate ? `${formatLongDate(sub.lastPaidDate)}${sub.lastPaidDate > today ? ' · paid ahead' : ''}` : 'Not marked yet',
    },
  ] : [];

  // In the home currency, converted by the server (#292); a same-currency yearly figure is still useful.
  const foreign = !!sub?.homeCurrency && sub.homeCurrency.toUpperCase() !== sub.currency.toUpperCase();
  const costLine = !sub ? null
    : sub.homeCurrencyMonthly != null && sub.homeCurrencyYearly != null
      ? foreign
        ? `≈ ${formatMoney(sub.homeCurrencyMonthly, sub.homeCurrency)} a month · ≈ ${formatMoney(sub.homeCurrencyYearly, sub.homeCurrency)} a year`
        : `${formatMoney(sub.homeCurrencyYearly, sub.homeCurrency)} a year`
      : foreign && sub.homeCurrencyAmount != null ? `≈ ${formatMoney(sub.homeCurrencyAmount, sub.homeCurrency)}` : null;
  // A trial costs nothing yet and an inactive plan nothing any more: say so, not a live yearly cost.
  const homeLine = !sub ? null
    : trial ? `After the trial${costLine ? ` · ${costLine}` : ''}`
    : inactive ? `Was ${costLine ?? `${CYCLE_LABEL[sub.cycleCadence].toLowerCase()} in ${sub.currency}`}`
    : costLine;

  // Paying early is fine for anything recurring; a one-time purchase only while it is outstanding.
  const canPay = !!sub && !!status && sub.isActive && !trial && (status.status === 'overdue' || sub.cycleCadence !== 'OneTime');
  // Its old date has long passed: the user says when it charges next.
  const reactivate = () => sub && pickDate(today > sub.nextBillingDate ? today : sub.nextBillingDate, (date) => void actions.reactivate(sub, date));
  const changing = !!sub && actions.busy === `change:${sub.id}`;

  const menuActions: SheetAction[] = sub && actions.canWrite ? [
    sub.isActive
      ? { label: 'Mark as cancelled', icon: 'cancel', onPress: () => void actions.markCancelled(sub) }
      : { label: 'Reactivate', icon: 'restart', onPress: reactivate },
    { label: 'Delete', icon: 'delete-outline', destructive: true, onPress: () => actions.remove(sub, () => router.back()) },
  ] : [];

  return (
    <Screen
      refreshing={loading && !!sub}
      onRefresh={reload}
      header={(
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingVertical: space.sm, paddingHorizontal: space.sm }}>
          <IconButton icon="arrow-left" label="Back" onPress={() => router.back()} />
          <View style={{ flex: 1 }} />
          <IconButton icon="pencil-outline" label="Edit" onPress={edit} disabled={!sub} />
          <IconButton icon="dots-vertical" label="More options" onPress={() => setMenu(true)} disabled={menuActions.length === 0} />
        </View>
      )}
      overlay={sub && (canPay || trial || inactive) ? (
        <View style={{ position: 'absolute', left: space.lg, right: space.lg, bottom: space.lg, flexDirection: 'row', gap: space.sm }}>
          {canPay ? (
            <Button label="Mark as paid" icon="check" variant="tonal" size="lg" style={{ flex: 1 }} onPress={() => void actions.markPaid(sub)}
              loading={actions.busy === `pay:${sub.id}`} disabled={!actions.canWrite} />
          ) : trial ? (
            <>
              <Button label="I cancelled it" variant="outlined" size="lg" style={{ flex: 1 }} onPress={() => void actions.markCancelled(sub)}
                disabled={!actions.canWrite} />
              <Button label="Keep it" icon="check" size="lg" style={{ flex: 1 }} onPress={() => void actions.keepTrial(sub)}
                loading={changing} disabled={!actions.canWrite} />
            </>
          ) : (
            <Button label="Reactivate" icon="restart" variant="tonal" size="lg" style={{ flex: 1 }} onPress={reactivate}
              loading={changing} disabled={!actions.canWrite} />
          )}
        </View>
      ) : undefined}
    >
      {error && sub ? <Banner tone="error" text={error} actionLabel="Retry" onAction={reload} /> : null}
      <AsyncView
        state={asyncState({ hasData: !!sub, error, errorStatus })}
        skeleton={<FormSkeleton cards={2} />}
        error={error}
        errorStatus={errorStatus}
        onRetry={reload}
      >
        {sub ? (
          <View style={{ gap: space.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingVertical: space.sm }}>
              <Logo url={sub.catalogLogoUrl} name={sub.customName} color={identity.ink} background={identity.soft} size={64} />
              <View style={{ flex: 1, gap: space.xs, alignItems: 'flex-start' }}>
                <Text variant="headlineSmall" accessibilityRole="header" numberOfLines={2}>{sub.customName}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
                  <Pill label={sub.categoryName ?? UNCATEGORISED} icon={identity.icon} />
                  {sub.isFreeTrial ? <Pill label="Trial" tone="tertiary" /> : null}
                  {!sub.isActive ? <Pill label="Inactive" /> : null}
                </View>
              </View>
            </View>

            <Card tone="default" style={{ borderRadius: shape.large, gap: space.xs }}>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm, flexWrap: 'wrap' }}>
                <Text variant="amountHeadline">{formatMoney(sub.costAmount, sub.currency)}</Text>
                <Text variant="titleMedium" color={colors.onSurfaceVariant}>{PER[sub.cycleCadence]}</Text>
              </View>
              <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{homeLine ?? `${CYCLE_LABEL[sub.cycleCadence]} in ${sub.currency}`}</Text>
              {alert ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingTop: space.xs }}>
                  <Icon name="alert-circle-outline" size={18} color={colors.renewalWarning} />
                  <Text variant="titleSmall" color={colors.renewalWarning} style={{ flexShrink: 1 }}>{alert}</Text>
                </View>
              ) : inactive ? (
                <Text variant="bodyMedium" color={colors.onSurfaceVariant} style={{ paddingTop: space.xs }}>
                  Inactive, so it is not in your spend and has no reminders. Reactivate it to pick its next charge date.
                </Text>
              ) : null}
            </Card>

            <View>
              {facts.map((fact, i) => (
                <ListItem
                  key={fact.label}
                  position={positionOf(i, facts.length)}
                  leading={<IconTile icon={fact.icon} />}
                  title={<Text variant="labelLarge" color={colors.onSurfaceVariant}>{fact.label}</Text>}
                  subtitle={<Text variant="bodyLarge" color={colors.onSurface}>{fact.value}</Text>}
                />
              ))}
            </View>
          </View>
        ) : null}
      </AsyncView>

      {actions.confirmDialog}
      <ActionSheet title={menu && sub ? sub.customName : null} onClose={() => setMenu(false)} actions={menuActions} />
    </Screen>
  );
}

function IconTile({ icon }: { icon: IconName }) {
  const { colors } = useTheme();
  return (
    <View style={{ width: 40, height: 40, borderRadius: shape.small, backgroundColor: colors.surfaceContainerHighest, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={22} color={colors.onSurfaceVariant} />
    </View>
  );
}
