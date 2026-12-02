import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { dashboardApi, subscriptionsApi, type BurnRate, type Subscription } from '@/api';
import { CACHE_KEYS } from '@/lib/cache';
import { useLoader, useOffline } from '@/lib/hooks';
import { asyncState } from '@/lib/loading';
import {
  burnRateWarning, categoryShares, daysUntil, dueSoon, formatMoney, homeEquivalent, NONE_FILTER, relativeDays, statusText, todayDateOnly,
  topSpendSummary, UNCATEGORISED,
} from '@/lib/logic';
import { syncReminders } from '@/lib/reminders';
import { useSubscriptionActions } from '@/lib/subscriptionActions';
import { shape, space, useTheme } from '@/theme';
import { Banner, Button, ButtonGroup, Card, EmptyState, FadeIn, ProgressBar, Tap, Text, Tile } from '@/ui';
import { SegmentRing } from '@/ui/charts';
import { Screen } from '@/ui/layout';
import { Logo } from '@/ui/logo';
import { AsyncView, CachedBanner, DashboardSkeleton } from '@/ui/states';

type Period = 'weekly' | 'monthly' | 'yearly';
const PERIOD_LABEL: Record<Period, string> = { weekly: 'per week', monthly: 'per month', yearly: 'per year' };
const PERIOD_NOUN: Record<Period, string> = { weekly: 'a week', monthly: 'a month', yearly: 'a year' };
const PERIOD_TITLE: Record<Period, string> = { weekly: 'Per week', monthly: 'Per month', yearly: 'Per year' };

type Breakdown = { monthlyAmount: number; weeklyAmount?: number; yearlyAmount?: number };

export default function Dashboard() {
  const { colors, category, payment } = useTheme();
  const offline = useOffline();
  const { data, loading, error, errorStatus, cached, cachedAt, reload } = useLoader<BurnRate>(dashboardApi.burnRate, CACHE_KEYS.burnRate);
  // The list feeds Due soon; it shares the list screen's mirror, so either screen warms the other.
  const subs = useLoader<Subscription[]>(subscriptionsApi.list, CACHE_KEYS.subscriptions);
  const actions = useSubscriptionActions();
  const [period, setPeriod] = useState<Period>('monthly');
  const refresh = () => { void reload(); void subs.reload(); };
  // Home is often the only screen opened: reschedule from its list as the Subscriptions tab does.
  useEffect(() => { if (subs.data) void syncReminders(subs.data); }, [subs.data]);

  const today = todayDateOnly();
  const warning = data ? burnRateWarning(data.unresolvedSubscriptionIds.length, data.oldestRateFetchedAt) : null;
  const topSource = data ? topSpendSummary(data.byPaymentSource) : null;
  const shares = data ? categoryShares(data.byCategory) : [];
  // The switch drives every amount here. The server sends each period (no client-side money math);
  // an older API or cache that lacks them keeps the breakdowns monthly, and says so.
  const periodKnown = !!data && [...data.byCategory, ...data.byPaymentSource].every((i) => i.weeklyAmount != null && i.yearlyAmount != null);
  const shown: Period = periodKnown ? period : 'monthly';
  const amountOf = (i: Breakdown) => (shown === 'weekly' ? i.weeklyAmount : shown === 'yearly' ? i.yearlyAmount : undefined) ?? i.monthlyAmount;
  // Bars are normalised against the leader, not the total: across eight categories a share-of-total
  // bar is a stub for everything below first place.
  const maxOf = (items: Breakdown[]) => Math.max(0, ...items.map(amountOf));
  const noSpend = !!data && data.yearly === 0 && data.oneTimeThisYear === 0 && data.byCategory.length === 0;
  // No spend is not the same as nothing tracked: trials and inactive subscriptions cost nothing.
  const trackedCount = subs.data ? subs.data.length : null;
  const due = subs.data ? dueSoon(subs.data, today) : null;
  const dueRows = due ? [...due.overdue, ...due.upcoming] : [];
  const openList = (params?: Record<string, string>) => router.navigate({ pathname: '/subscriptions', params });

  // What the hero's number is made of, and what charges next.
  const activeCount = subs.data?.filter((s) => s.isActive && !s.isFreeTrial).length ?? 0;
  const trialCount = subs.data?.filter((s) => s.isActive && s.isFreeTrial).length ?? 0;
  const nextUp = subs.data?.filter((s) => s.isActive && !s.isFreeTrial && s.nextBillingDate >= today)
    .sort((a, b) => a.nextBillingDate.localeCompare(b.nextBillingDate))[0];
  const heroContext = subs.data ? `${activeCount} active${trialCount ? ` · ${trialCount} on trial` : ''}${nextUp ? ` · next: ${nextUp.customName} ${relativeDays(nextUp.nextBillingDate, today)}` : ''}` : null;

  // Money owed and money about to go are different sums; a trial costs nothing until it is kept.
  // A total only when the server converted every row; otherwise a count rather than a wrong sum.
  const sumOf = (rows: Subscription[]) => rows.length > 0 && rows.every((s) => s.homeCurrencyAmount != null && s.homeCurrency)
    ? formatMoney(rows.reduce((sum, s) => sum + (s.homeCurrencyAmount ?? 0), 0), rows[0].homeCurrency) : null;
  const owed = due?.overdue.filter((s) => !s.isFreeTrial) ?? [];
  const coming = due?.upcoming.filter((s) => !s.isFreeTrial) ?? [];
  const trials = dueRows.filter((s) => s.isFreeTrial);
  const dueSummary = [
    owed.length ? `${sumOf(owed) ?? owed.length} overdue` : null,
    coming.length ? `${sumOf(coming) ?? coming.length} due this week` : null,
    trials.length ? `${trials.length} ${trials.length === 1 ? 'trial' : 'trials'}` : null,
  ].filter(Boolean).join(' · ');

  // Due soon (#275): what is about to charge, with the overdue ones payable from here. Outside the
  // spend layout too: a free trial costs nothing, so an account with only a trial has no burn rate
  // but does have a deadline to show.
  const dueCard = due && dueRows.length > 0 ? (
    <Card>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: space.sm }}>
        <Text variant="titleLargeEmphasized" accessibilityRole="header">Due soon</Text>
        <Text variant="labelLarge" color={colors.onSurfaceVariant}>{dueSummary}</Text>
      </View>
      {dueRows.map((sub) => {
        const { status, short, long } = statusText(sub, today);
        // One line where the row also holds Mark paid; the full wording stays the spoken label.
        const when = status === 'overdue' ? short : status === 'trialEnded' ? `${short} · kept it?` : long;
        const overdue = status === 'overdue';
        const id = category(sub.categoryName);
        const equivalent = homeEquivalent(sub);
        const amount = formatMoney(sub.costAmount, sub.currency);
        return (
          <Tap key={sub.id} radius={shape.medium} scaleOnPress={false} onPress={() => router.push(`/subscription/${sub.id}`)}
            accessibilityRole="button" accessibilityLabel={`${sub.customName}, ${amount}${sub.isFreeTrial ? ' after the trial' : ''}, ${long}`}
            accessibilityActions={overdue && actions.canWrite ? [{ name: 'pay', label: 'Mark as paid' }] : undefined}
            onAccessibilityAction={() => void actions.markPaid(sub)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingVertical: space.xs }}>
            <Logo url={sub.catalogLogoUrl} name={sub.customName} color={id.ink} background={id.soft} size={40} />
            <View style={{ flex: 1 }}>
              <Text variant="titleMedium" numberOfLines={1}>{sub.customName}</Text>
              <Text variant="bodyMedium" numberOfLines={2}
                color={overdue || status === 'trialEnded' ? colors.renewalWarning : daysUntil(sub.nextBillingDate, today) === 0 ? colors.primary : colors.onSurfaceVariant}>{when}</Text>
            </View>
            {/* The amount is always shown: an overdue row is the one that most needs it. */}
            <View style={{ alignItems: 'flex-end', gap: space.xxs }}>
              <Text variant="amountLabel">{amount}</Text>
              {sub.isFreeTrial ? <Text variant="labelMedium" color={colors.onSurfaceVariant}>after trial</Text>
                : equivalent ? <Text variant="labelMedium" color={colors.onSurfaceVariant}>{equivalent}</Text> : null}
              {overdue ? (
                <Button label="Mark paid" variant="tonal" onPress={() => void actions.markPaid(sub)}
                  loading={actions.busy === `pay:${sub.id}`} disabled={!actions.canWrite} />
              ) : null}
            </View>
          </Tap>
        );
      })}
      <Button label="See all subscriptions" variant="text" onPress={() => openList()} style={{ alignSelf: 'flex-start' }} />
    </Card>
  ) : null;

  const topShare = shares[0];

  return (
    <Screen title="Overview" subtitle="Burn rate" refreshing={(loading && !!data) || (subs.loading && !!subs.data)} onRefresh={refresh}>
      {/* Two requests feed this screen: either one showing its mirror makes the screen a mirror,
          and Retry reloads both. */}
      {cached || subs.cached ? (
        <CachedBanner savedAt={cached ? cachedAt : subs.cachedAt} status={errorStatus ?? subs.errorStatus} offline={offline} onRetry={refresh} />
      ) : null}
      {/* A failed reload over live figures: keep them, say so. The list failing alone is said here
          too, or Due soon would vanish without a word. */}
      {data && (error || subs.error) ? (
        <Banner tone="error" text={error ?? `${subs.data ? "Due soon isn't up to date." : "Due soon couldn't load."} ${subs.error}`} actionLabel="Retry" onAction={refresh} />
      ) : null}
      {warning ? <Banner tone="info" text={warning} /> : null}

      <AsyncView
        state={asyncState({ hasData: !!data, empty: noSpend, error, errorStatus })}
        skeleton={<DashboardSkeleton />}
        error={error}
        errorStatus={errorStatus}
        onRetry={reload}
        empty={trackedCount ? (
          <View style={{ gap: space.md }}>
            {dueCard}
            <EmptyState icon="pause-circle-outline" title="No active spend"
            body={`Your ${trackedCount === 1 ? 'subscription is a free trial or paused' : `${trackedCount} subscriptions are free trials or paused`}, so nothing counts towards your burn rate yet.`}
            action={<Button label="View subscriptions" icon="calendar-sync-outline" variant="tonal" onPress={() => router.navigate('/subscriptions')} />} />
          </View>
        ) : (
          <EmptyState icon="rocket-launch-outline" title="Nothing tracked yet"
            body="Add your first subscription and your burn rate shows up here."
            action={<Button label="Add subscription" icon="plus" onPress={() => router.push('/subscription/new')} disabled={offline} />} />
        )}
      >
        {data ? (
          <View style={{ gap: space.md }}>
            {/* Hero: the one number this app exists to show, in display type on the primary container. */}
            <Card tone="primary" style={{ borderRadius: shape.extraLarge, paddingVertical: space.xxl + space.xs, gap: space.xl }}>
              <View style={{ gap: space.xs }}>
                <Text variant="labelLarge" color={colors.onPrimaryContainer}>You spend</Text>
                {/* Re-keyed per period, so a new figure settles in instead of the digits snapping over. */}
                <FadeIn key={period} rise style={{ gap: space.xs }}>
                  <Text variant="amountDisplay" color={colors.onPrimaryContainer} adjustsFontSizeToFit numberOfLines={1}>
                    {formatMoney(data[period], data.homeCurrency)}
                  </Text>
                  <Text variant="titleMedium" color={colors.onPrimaryContainer}>{PERIOD_LABEL[period]} on subscriptions</Text>
                </FadeIn>
                {heroContext ? <Text variant="bodyMedium" color={colors.onPrimaryContainer} style={{ opacity: 0.8 }}>{heroContext}</Text> : null}
              </View>
              <ButtonGroup<Period>
                onPrimaryContainer
                value={period}
                onChange={setPeriod}
                options={[{ value: 'weekly', label: 'Week' }, { value: 'monthly', label: 'Month' }, { value: 'yearly', label: 'Year' }]}
              />
            </Card>

            {dueCard}

            {data.oneTimeThisYear > 0 ? (
              <Card tone="tertiary" style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
                <Tile icon="cash-check" color={colors.onTertiaryContainer} background={colors.surfaceContainerLowest} />
                <View style={{ flex: 1 }}>
                  <Text variant="labelLarge" color={colors.onTertiaryContainer}>One-time payments this year</Text>
                  <Text variant="amountHeadline" color={colors.onTertiaryContainer}>{formatMoney(data.oneTimeThisYear, data.homeCurrency)}</Text>
                </View>
              </Card>
            ) : null}

            {/* Where it goes (#284): the ring and the per-category list as one card, each said once. */}
            {data.byCategory.length > 0 ? (
              <Card>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
                  {shares.length > 0 ? (
                    <View accessible accessibilityRole="image"
                      accessibilityLabel={`Spend by category: ${shares.map((s) => `${s.categoryId ? s.categoryName : UNCATEGORISED} ${Math.round(s.share * 100)}%`).join(', ')}`}>
                      <SegmentRing size={88}
                        segments={shares.map((s) => ({ key: s.categoryId ?? s.categoryName, share: s.share, color: category(s.categoryName).color }))} />
                    </View>
                  ) : null}
                  <View style={{ flex: 1, gap: space.xxs }}>
                    <Text variant="titleLargeEmphasized" accessibilityRole="header">Where it goes</Text>
                    <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{PERIOD_TITLE[shown]}, in {data.homeCurrency}</Text>
                    {topShare ? (
                      <Text variant="bodyMedium" color={colors.onSurfaceVariant}>
                        {`${topShare.categoryId ? topShare.categoryName : UNCATEGORISED} is ${Math.round(topShare.share * 100)}% of it.`}
                      </Text>
                    ) : null}
                  </View>
                </View>
                {data.byCategory.map((item) => {
                  const id = category(item.categoryName);
                  const name = item.categoryId ? item.categoryName : UNCATEGORISED;
                  const share = shares.find((s) => s.categoryId === item.categoryId)?.share;
                  return (
                    // Opens the list on this category; the uncategorised row on the ones that need one.
                    <Tap key={item.categoryId ?? item.categoryName} radius={shape.small} scaleOnPress={false}
                      onPress={() => openList({ categoryId: item.categoryId ?? NONE_FILTER, filterLabel: name })}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.xs }}
                      accessibilityRole="button"
                      accessibilityLabel={`${name}, ${formatMoney(amountOf(item), data.homeCurrency)} ${PERIOD_NOUN[shown]}${share != null ? `, ${Math.round(share * 100)}%` : ''}`}>
                      <Tile icon={id.icon} color={id.ink} background={id.soft} size={40} />
                      <View style={{ flex: 1, gap: space.xs + space.xxs }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
                          <Text variant="titleMedium" numberOfLines={1} style={{ flexShrink: 1 }}>{name}</Text>
                          <Text variant="amountLabel">
                            {share != null ? <Text variant="labelMedium" color={colors.onSurfaceVariant}>{`${Math.round(share * 100)}%  `}</Text> : null}
                            {formatMoney(amountOf(item), data.homeCurrency)}
                          </Text>
                        </View>
                        <ProgressBar value={amountOf(item) / (maxOf(data.byCategory) || 1)} color={id.color} />
                      </View>
                    </Tap>
                  );
                })}
              </Card>
            ) : null}

            {data.byPaymentSource.length > 0 ? (
              <Card>
                <Text variant="titleLargeEmphasized" accessibilityRole="header">By payment source</Text>
                {topSource ? <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{topSource}</Text> : null}
                {data.byPaymentSource.map((item) => {
                  // Unassigned is nobody's card: neutral. A missing type on a real source (an older
                  // API or a cached response) reads as a card.
                  const id = item.paymentSourceId ? payment(item.paymentSourceType ?? 'Card') : category(null);
                  return (
                    // The unassigned row opens the list on the subscriptions that need a source.
                    <Tap key={item.paymentSourceId ?? item.paymentSourceLabel} radius={shape.small} scaleOnPress={false}
                      onPress={() => openList({ paymentSourceId: item.paymentSourceId ?? NONE_FILTER, filterLabel: item.paymentSourceId ? item.paymentSourceLabel : 'No payment source' })}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.xs }}
                      accessibilityRole="button"
                      accessibilityLabel={`${item.paymentSourceLabel}, ${formatMoney(amountOf(item), data.homeCurrency)} ${PERIOD_NOUN[shown]}`}>
                      <Tile icon={item.paymentSourceId ? id.icon : 'help-circle-outline'} color={id.ink} background={id.soft} size={40} />
                      <View style={{ flex: 1, gap: space.xs + space.xxs }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
                          <Text variant="titleMedium" numberOfLines={1} style={{ flexShrink: 1 }}>{item.paymentSourceLabel}</Text>
                          <Text variant="amountLabel">{formatMoney(amountOf(item), data.homeCurrency)}</Text>
                        </View>
                        <ProgressBar value={amountOf(item) / (maxOf(data.byPaymentSource) || 1)} color={id.ink} />
                      </View>
                    </Tap>
                  );
                })}
              </Card>
            ) : null}
          </View>
        ) : null}
      </AsyncView>
      {actions.confirmDialog}
    </Screen>
  );
}
