import Storage from 'expo-sqlite/kv-store';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { subscriptionsApi, type Subscription } from '@/api';
import { CACHE_KEYS } from '@/lib/cache';
import { useLoader, useOffline } from '@/lib/hooks';
import { asyncState } from '@/lib/loading';
import {
  CYCLE_LABEL, filterSubscriptions, formatDayDate, formatMoney, groupSubscriptions, homeEquivalent, relativeDays, sectionByDue, sortByCost, statusText,
} from '@/lib/logic';
import { syncReminders } from '@/lib/reminders';
import { useSubscriptionActions } from '@/lib/subscriptionActions';
import { space, useTheme } from '@/theme';
import { Banner, Button, ButtonGroup, EmptyState, Fab, IconButton, ListItem, OfflineBanner, Pill, positionOf, SearchBar, SectionHeader, Text } from '@/ui';
import { Screen } from '@/ui/layout';
import { Logo } from '@/ui/logo';
import { ActionSheet } from '@/ui/sheets';
import { AsyncView, CachedBanner, ListSkeleton } from '@/ui/states';

type Sort = 'due' | 'category' | 'cost';
const SORT_KEY = 'prefs:subscriptions-sort';
const readSort = (): Sort => {
  try {
    const stored = Storage.getItemSync(SORT_KEY);
    return stored === 'category' || stored === 'cost' ? stored : 'due';
  } catch {
    return 'due';
  }
};

export default function Subscriptions() {
  const { colors, category } = useTheme();
  const offline = useOffline();
  // Set by Home, Categories and Payment sources to open the list on one category or card.
  const params = useLocalSearchParams<{ categoryId?: string; paymentSourceId?: string; filterLabel?: string }>();
  const { data, loading, error, errorStatus, cached, cachedAt, reload } = useLoader(subscriptionsApi.list, CACHE_KEYS.subscriptions);
  const { markPaid, markCancelled, keepTrial, remove, busy, canWrite, confirmDialog } = useSubscriptionActions();
  const [menuFor, setMenuFor] = useState<Subscription | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSortState] = useState<Sort>(readSort);
  const setSort = (next: Sort) => {
    setSortState(next);
    Storage.setItemAsync(SORT_KEY, next).catch(() => undefined);
  };

  // Reminders are re-derived from whichever list won - live or the offline mirror. Writes reschedule
  // on their own (resyncReminders), so this covers changes made on another device.
  useEffect(() => { if (data) void syncReminders(data); }, [data]);

  const filter = { categoryId: params.categoryId ?? null, paymentSourceId: params.paymentSourceId ?? null };
  const filtered = data ? filterSubscriptions(data, { ...filter, query }) : [];
  const sections: { title: string; data: Subscription[]; summary?: string }[] = sort === 'due' ? sectionByDue(filtered)
    : sort === 'cost' ? (filtered.length ? [{ title: 'By monthly cost', data: sortByCost(filtered) }] : [])
    : groupSubscriptions(filtered).map((g) => ({ title: g.title, data: g.data, summary: g.summary }));
  const filterLabel = filter.categoryId || filter.paymentSourceId ? (params.filterLabel || 'Filtered') : null;
  const clearFilter = () => router.setParams({ categoryId: undefined, paymentSourceId: undefined, filterLabel: undefined });
  const add = () => router.push('/subscription/new');
  const hasAny = !!data && data.length > 0;
  // Counted as Home counts them: trials and inactive ones apart from what is being paid for.
  const subtitle = data ? [
    `${data.filter((s) => s.isActive && !s.isFreeTrial).length} active`,
    `${data.filter((s) => s.isActive && s.isFreeTrial).length} on trial`,
    `${data.filter((s) => !s.isActive).length} inactive`,
  ].filter((part) => !part.startsWith('0 ')).join(' · ') : undefined;

  return (
    <Screen
      title="Subscriptions"
      subtitle={subtitle}
      refreshing={loading && !!data}
      onRefresh={reload}
      // One Add button at a time: the empty state already has one (#291). Drawn beside the tab bar.
      overlay={hasAny ? <Fab compact icon="plus" label="Add subscription" onPress={add} disabled={offline} /> : undefined}
    >
      {offline ? <OfflineBanner />
        : cached ? <CachedBanner savedAt={cachedAt} status={errorStatus} offline={offline} onRetry={reload} />
        : null}
      {error && data ? <Banner tone="error" text={error} actionLabel="Retry" onAction={reload} /> : null}

      <AsyncView
        state={asyncState({ hasData: !!data, empty: data?.length === 0, error, errorStatus })}
        skeleton={<ListSkeleton rows={5} />}
        error={error}
        errorStatus={errorStatus}
        onRetry={reload}
        empty={(
          <EmptyState icon="calendar-plus" title="No subscriptions yet" body="Add one to see when it renews and what it costs you each month."
            action={<Button label="Add subscription" icon="plus" onPress={add} disabled={offline} />} />
        )}
      >
        <View style={{ gap: space.md }}>
          <SearchBar value={query} onChangeText={setQuery} placeholder={data ? `Search ${data.length} subscriptions` : 'Search subscriptions'} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
            <Text variant="labelLarge" color={colors.onSurfaceVariant}>Sort by</Text>
            <View style={{ flex: 1 }}>
              <ButtonGroup<Sort>
                value={sort}
                onChange={setSort}
                options={[{ value: 'due', label: 'Due date' }, { value: 'category', label: 'Category' }, { value: 'cost', label: 'Cost' }]}
              />
            </View>
          </View>
          {filterLabel ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <Pill label={`Showing: ${filterLabel}`} tone="tertiary" icon="filter-variant" />
              <IconButton icon="close" label="Clear filter" onPress={clearFilter} />
            </View>
          ) : null}
        </View>

        {sections.length === 0 ? (
          <EmptyState icon="magnify" title="Nothing matches" body={query ? `No subscription is called "${query.trim()}".` : 'No subscriptions here yet.'}
            action={query ? <Button label="Clear search" variant="tonal" onPress={() => setQuery('')} />
              : filterLabel ? <Button label="Show all" variant="tonal" onPress={clearFilter} /> : undefined} />
        ) : null}

        {sections.map((section) => (
          <View key={section.title}>
            <SectionHeader title={section.title} summary={section.summary ?? `${section.data.length} ${section.data.length === 1 ? 'subscription' : 'subscriptions'}`} />
            {section.data.map((sub, i) => {
              const { status, short, long } = statusText(sub);
              const overdue = status === 'overdue';
              const trialEnded = status === 'trialEnded';
              const id = category(sub.categoryName);
              // Sorted by monthly cost: say what that is where the price alone does not.
              const perMonth = sort === 'cost' && sub.cycleCadence !== 'Monthly' && sub.homeCurrencyMonthly != null && sub.homeCurrency
                ? `≈ ${formatMoney(sub.homeCurrencyMonthly, sub.homeCurrency)} a month` : null;
              const equivalent = homeEquivalent(sub);
              const price = `${formatMoney(sub.costAmount, sub.currency)} · ${CYCLE_LABEL[sub.cycleCadence]}`;
              const soon = status === 'dueSoon' || status === 'trial';
              return (
                <ListItem
                  key={sub.id}
                  position={positionOf(i, section.data.length)}
                  accessibilityLabel={`${sub.customName}, ${price}${equivalent ? `, ${equivalent}` : ''}${perMonth ? `, ${perMonth}` : ''}, ${long}`}
                  onPress={() => router.push(`/subscription/${sub.id}`)}
                  onLongPress={() => setMenuFor(sub)}
                  // The row is one TalkBack stop; its buttons are offered as actions instead.
                  actions={[
                    ...(overdue && canWrite ? [{ label: 'Mark as paid', run: () => void markPaid(sub) }] : []),
                    ...(trialEnded && canWrite ? [{ label: 'Keep it', run: () => void keepTrial(sub) }, { label: 'I cancelled it', run: () => void markCancelled(sub) }] : []),
                    { label: 'More options', run: () => setMenuFor(sub) },
                  ]}
                  leading={<Logo url={sub.catalogLogoUrl} name={sub.customName} color={id.ink} background={id.soft} size={40} />}
                  title={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                      <Text variant="titleMedium" numberOfLines={1} style={{ flexShrink: 1 }}>{sub.customName}</Text>
                      {sub.isFreeTrial ? <Pill label="Trial" tone="tertiary" /> : null}
                      {!sub.isActive ? <Pill label="Inactive" /> : null}
                    </View>
                  }
                  subtitle={
                    <View>
                      <Text variant="amountLabel" color={colors.onSurfaceVariant} numberOfLines={1}>
                        {equivalent ? `${price} · ${equivalent}` : price}
                      </Text>
                      {/* Its own line: beside a yearly price and the trailing date it was cut off. */}
                      {perMonth ? <Text variant="labelMedium" color={colors.onSurfaceVariant} numberOfLines={1}>{perMonth}</Text> : null}
                      {/* The trailing slot holds Mark paid, so what is owed is said here. Never colour alone: it says so. */}
                      {overdue ? <Text variant="labelMedium" color={colors.renewalWarning} numberOfLines={1}>{short}</Text> : null}
                    </View>
                  }
                  trailing={overdue ? (
                    <Button label="Mark paid" variant="tonal" onPress={() => void markPaid(sub)}
                      loading={busy === `pay:${sub.id}`} disabled={!canWrite} />
                  ) : trialEnded ? (
                    <View style={{ alignItems: 'flex-end', gap: space.xxs }}>
                      <Text variant="labelLarge" color={colors.renewalWarning}>Trial ended</Text>
                      <Text variant="labelMedium" color={colors.onSurfaceVariant}>Kept it?</Text>
                    </View>
                  ) : sub.isActive ? (
                    // Every row the same way: how long, then the date.
                    <View style={{ alignItems: 'flex-end', gap: space.xxs }}>
                      <Text variant="labelLarge" color={soon ? colors.primary : colors.onSurfaceVariant}>{relativeDays(sub.nextBillingDate)}</Text>
                      <Text variant="labelMedium" color={colors.onSurfaceVariant}>{formatDayDate(sub.nextBillingDate)}</Text>
                    </View>
                  ) : null}
                />
              );
            })}
          </View>
        ))}
      </AsyncView>

      {confirmDialog}
      <ActionSheet
        title={menuFor?.customName ?? null}
        onClose={() => setMenuFor(null)}
        actions={menuFor ? [
          { label: 'Edit', icon: 'pencil-outline', onPress: () => router.push(`/subscription/edit/${menuFor.id}`) },
          ...(statusText(menuFor).status === 'overdue' && canWrite ? [{ label: 'Mark as paid', icon: 'check-circle-outline' as const, onPress: () => void markPaid(menuFor) }] : []),
          ...(menuFor.isActive && canWrite ? [{ label: 'Mark as cancelled', icon: 'cancel' as const, onPress: () => void markCancelled(menuFor) }] : []),
          ...(canWrite ? [{ label: 'Delete', icon: 'delete-outline' as const, destructive: true, onPress: () => remove(menuFor) }] : []),
        ] : []}
      />
    </Screen>
  );
}
