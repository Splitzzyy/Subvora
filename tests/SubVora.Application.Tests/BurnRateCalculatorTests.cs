using SubVora.Application.Currency;
using SubVora.Application.Dashboard;
using SubVora.Application.Subscriptions;
using SubVora.Domain.Enums;

namespace SubVora.Application.Tests;

public class BurnRateCalculatorTests
{
    private readonly FakeFxRateService _fxRateService = new();
    private readonly BurnRateCalculator _calculator;

    public BurnRateCalculatorTests()
    {
        _calculator = new BurnRateCalculator(_fxRateService);
    }

    private static SubscriptionDto RecurringSubscription(decimal cost, BillingCycleType cycle, bool isFreeTrial = false, bool isActive = true, string currency = "USD", Guid? categoryId = null, string? categoryName = null, Guid? paymentSourceId = null, string? paymentSourceLabel = null, PaymentSourceType? paymentSourceType = null) => new()
    {
        Id = Guid.NewGuid(),
        CustomName = "Test Subscription",
        CostAmount = cost,
        Currency = currency,
        CycleCadence = cycle,
        PurchaseDate = new DateOnly(DateTime.UtcNow.Year, 1, 1),
        NextBillingDate = new DateOnly(DateTime.UtcNow.Year, 2, 1),
        AlertDaysAdvance = 3,
        CategoryId = categoryId,
        CategoryName = categoryName,
        PaymentSourceId = paymentSourceId,
        PaymentSourceLabel = paymentSourceLabel,
        PaymentSourceType = paymentSourceType,
        IsFreeTrial = isFreeTrial,
        IsActive = isActive,
        CreatedAt = DateTimeOffset.UtcNow,
    };

    private static SubscriptionDto OneTimeSubscription(decimal cost, DateOnly purchaseDate, bool isActive = true, string currency = "USD", bool isFreeTrial = false) => new()
    {
        Id = Guid.NewGuid(),
        CustomName = "One-Time Purchase",
        CostAmount = cost,
        Currency = currency,
        CycleCadence = BillingCycleType.OneTime,
        PurchaseDate = purchaseDate,
        NextBillingDate = purchaseDate,
        AlertDaysAdvance = 3,
        IsFreeTrial = isFreeTrial,
        IsActive = isActive,
        CreatedAt = DateTimeOffset.UtcNow,
    };

    [Fact]
    public async Task OneTimePurchase_OnAFreeTrial_IsExcludedFromOneTimeThisYear()
    {
        // The free-trial guard used to sit *after* the OneTime branch returned, so a one-time
        // purchase marked as a trial was never tested against it and counted in full.
        var subscriptions = new[]
        {
            OneTimeSubscription(99m, new DateOnly(DateTime.UtcNow.Year, 3, 1), isFreeTrial: true),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(0m, result.OneTimeThisYear);
    }

    [Fact]
    public async Task OneTimePurchase_NotOnAFreeTrial_StillCounts()
    {
        // The other half of the guard: excluding trials must not quietly exclude real purchases.
        var subscriptions = new[]
        {
            OneTimeSubscription(99m, new DateOnly(DateTime.UtcNow.Year, 3, 1), isFreeTrial: false),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(99m, result.OneTimeThisYear);
    }

    [Fact]
    public async Task CalculatesWeeklyMonthlyYearly_ForMixOfCycles()
    {
        // Each subscription costs 1200 a year, by four different routes.
        var subscriptions = new[]
        {
            RecurringSubscription(1200m / 52, BillingCycleType.Weekly),
            RecurringSubscription(100m, BillingCycleType.Monthly),
            RecurringSubscription(300m, BillingCycleType.Quarterly),
            RecurringSubscription(1200m, BillingCycleType.Yearly),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(4800m, result.Yearly);
        Assert.Equal(400m, result.Monthly);
        Assert.Equal(Math.Round(4800m / 52, 2), result.Weekly);
    }

    [Theory]
    // The reported bug: 1000 a month read as 12166.67 a year, because normalising to a daily rate
    // over a 30-day month and a 365-day year makes a year 12.17 months long.
    [InlineData(1000, BillingCycleType.Monthly, 12000)]
    [InlineData(300, BillingCycleType.Quarterly, 1200)]
    [InlineData(100, BillingCycleType.Weekly, 5200)]
    [InlineData(12000, BillingCycleType.Yearly, 12000)]
    public async Task AnnualTotalIsTheCostTimesTheNumberOfCharges(decimal cost, BillingCycleType cadence, decimal expectedYearly)
    {
        var result = await _calculator.CalculateAsync([RecurringSubscription(cost, cadence)], "USD");

        Assert.Equal(expectedYearly, result.Yearly);
    }

    [Fact]
    public async Task MonthlySubscription_ReadsBackAsItsOwnCostPerMonth()
    {
        // The figure a user checks first, and the one the bug report was written against.
        var result = await _calculator.CalculateAsync([RecurringSubscription(1000m, BillingCycleType.Monthly)], "USD");

        Assert.Equal(1000m, result.Monthly);
        Assert.Equal(12000m, result.Yearly);
    }

    [Fact]
    public async Task WeeklySubscription_ReadsBackAsItsOwnCostPerWeek()
    {
        var result = await _calculator.CalculateAsync([RecurringSubscription(100m, BillingCycleType.Weekly)], "USD");

        Assert.Equal(100m, result.Weekly);
        Assert.Equal(5200m, result.Yearly);
    }

    [Fact]
    public async Task TheThreeHorizonsAgreeWithEachOther()
    {
        // Monthly x 12 and Weekly x 52 must both come back to Yearly. Under the old daily-rate
        // normalisation they did not: the three were separate projections of a fractional rate.
        var subscriptions = new[]
        {
            RecurringSubscription(1000m, BillingCycleType.Monthly),
            RecurringSubscription(300m, BillingCycleType.Quarterly),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(result.Yearly, result.Monthly * 12);

        // Weekly is rounded to the cent before the client ever sees it, so multiplying it back by
        // 52 amplifies that rounding by up to 26 cents. Exact equality is the wrong assertion; that
        // the two agree to well under a currency unit is the real property.
        Assert.True(
            Math.Abs(result.Weekly * 52 - result.Yearly) < 0.5m,
            $"Weekly {result.Weekly} x 52 should be within half a unit of Yearly {result.Yearly}.");
    }

    [Fact]
    public async Task ExcludesOneTimePurchasesFromRecurringTotals_ButSumsThemSeparately()
    {
        var thisYear = DateTime.UtcNow.Year;
        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly),
            OneTimeSubscription(99m, new DateOnly(thisYear, 3, 15)),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        // 30 a month is 360 a year, so 360/52 = 6.92 a week. The old daily-rate math said 7.00,
        // by treating a month as 30 days and a year as 365 - which prices a year at 12.17 months.
        Assert.Equal(6.92m, result.Weekly);
        Assert.Equal(30m, result.Monthly);
        Assert.Equal(99m, result.OneTimeThisYear);
    }

    [Fact]
    public async Task OneTimePurchase_FromAPastYear_IsExcludedFromOneTimeThisYear()
    {
        var lastYear = DateTime.UtcNow.Year - 1;
        var subscriptions = new[] { OneTimeSubscription(99m, new DateOnly(lastYear, 12, 31)) };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(0m, result.OneTimeThisYear);
    }

    [Fact]
    public async Task ExcludesActiveFreeTrialsFromTotals()
    {
        var subscriptions = new[] { RecurringSubscription(30m, BillingCycleType.Monthly, isFreeTrial: true) };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(0m, result.Weekly);
        Assert.Equal(0m, result.Monthly);
        Assert.Equal(0m, result.Yearly);
    }

    [Fact]
    public async Task IncludesConvertedTrialOnceIsFreeTrialIsFalse()
    {
        var subscriptions = new[] { RecurringSubscription(30m, BillingCycleType.Monthly, isFreeTrial: false) };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(30m, result.Monthly);
    }

    [Fact]
    public async Task ExcludesInactiveSubscriptionsFromAllTotals()
    {
        var thisYear = DateTime.UtcNow.Year;
        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly, isActive: false),
            OneTimeSubscription(99m, new DateOnly(thisYear, 6, 1), isActive: false),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(0m, result.Monthly);
        Assert.Equal(0m, result.OneTimeThisYear);
    }

    [Fact]
    public async Task NoSubscriptions_ReturnsAllZeroes()
    {
        var result = await _calculator.CalculateAsync([], "USD");

        Assert.Equal(0m, result.Weekly);
        Assert.Equal(0m, result.Monthly);
        Assert.Equal(0m, result.Yearly);
        Assert.Equal(0m, result.OneTimeThisYear);
    }

    [Fact]
    public async Task ConvertsMixedCurrencySubscriptionsToHomeCurrencyBeforeSumming()
    {
        _fxRateService.SetRate("EUR", "USD", 1.1m);
        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly, currency: "USD"),
            RecurringSubscription(30m, BillingCycleType.Monthly, currency: "EUR"),
            OneTimeSubscription(100m, new DateOnly(DateTime.UtcNow.Year, 3, 1), currency: "EUR"),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        // USD sub: 30/month. EUR sub converted: 30 * 1.1 = 33/month. Sum = 63/month.
        Assert.Equal(63m, result.Monthly);
        Assert.Equal(110m, result.OneTimeThisYear);
        Assert.Equal("USD", result.HomeCurrency);
        Assert.Empty(result.UnresolvedSubscriptionIds);
    }

    [Fact]
    public async Task MissingFxRateForAPair_ExcludesThatSubscriptionAndFlagsIt()
    {
        var resolvedSubscription = RecurringSubscription(30m, BillingCycleType.Monthly, currency: "USD");
        var unresolvedSubscription = RecurringSubscription(30m, BillingCycleType.Monthly, currency: "JPY");
        var subscriptions = new[] { resolvedSubscription, unresolvedSubscription };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        // Only the USD subscription contributes; JPY has no cached rate and is excluded, not zeroed.
        Assert.Equal(30m, result.Monthly);
        Assert.Equal([unresolvedSubscription.Id], result.UnresolvedSubscriptionIds);
    }

    [Fact]
    public async Task ReportsTheOldestRateItUsed_SoAStalledRefreshJobIsVisible()
    {
        var fresh = DateTimeOffset.UtcNow.AddHours(-2);
        var stale = DateTimeOffset.UtcNow.AddDays(-31);
        _fxRateService.SetRate("EUR", "USD", 1.1m, fresh);
        _fxRateService.SetRate("GBP", "USD", 1.3m, stale);

        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly, currency: "EUR"),
            RecurringSubscription(30m, BillingCycleType.Monthly, currency: "GBP"),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        // A month-old rate still converts - the age is reported, not enforced.
        Assert.Empty(result.UnresolvedSubscriptionIds);
        Assert.Equal(stale, result.OldestRateFetchedAt);
    }

    [Fact]
    public async Task NoConversionNeeded_LeavesTheRateAgeUnset()
    {
        var subscriptions = new[] { RecurringSubscription(30m, BillingCycleType.Monthly, currency: "USD") };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Null(result.OldestRateFetchedAt);
    }

    [Fact]
    public async Task GroupsMonthlySpendByCategory_ExcludingOneTimeAndTrials()
    {
        var streamingCategoryId = Guid.NewGuid();
        var utilitiesCategoryId = Guid.NewGuid();
        var thisYear = DateTime.UtcNow.Year;
        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly, categoryId: streamingCategoryId, categoryName: "Streaming"),
            RecurringSubscription(30m, BillingCycleType.Monthly, categoryId: streamingCategoryId, categoryName: "Streaming"),
            RecurringSubscription(30m, BillingCycleType.Monthly, categoryId: utilitiesCategoryId, categoryName: "Utilities"),
            RecurringSubscription(30m, BillingCycleType.Monthly, categoryId: streamingCategoryId, categoryName: "Streaming", isFreeTrial: true),
            OneTimeSubscription(99m, new DateOnly(thisYear, 3, 15)),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(2, result.ByCategory.Count);
        var streaming = result.ByCategory.Single(c => c.CategoryId == streamingCategoryId);
        Assert.Equal("Streaming", streaming.CategoryName);
        Assert.Equal(60m, streaming.MonthlyAmount);
        // Per week and per year from the same annual figure, so Home's period switch moves the
        // breakdowns with the headline: 720 a year is 13.85 a week, not 60 / 4.
        Assert.Equal(720m, streaming.YearlyAmount);
        Assert.Equal(13.85m, streaming.WeeklyAmount);
        var utilities = result.ByCategory.Single(c => c.CategoryId == utilitiesCategoryId);
        Assert.Equal("Utilities", utilities.CategoryName);
        Assert.Equal(30m, utilities.MonthlyAmount);
        // The breakdown adds back up to the headline, rather than being a separate projection.
        Assert.Equal(result.Monthly, result.ByCategory.Sum(c => c.MonthlyAmount));
    }

    [Fact]
    public async Task SubscriptionsWithNoCategory_GroupUnderUncategorized()
    {
        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly),
            RecurringSubscription(30m, BillingCycleType.Monthly),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        var uncategorized = Assert.Single(result.ByCategory);
        Assert.Null(uncategorized.CategoryId);
        Assert.Equal("Uncategorized", uncategorized.CategoryName);
        Assert.Equal(60m, uncategorized.MonthlyAmount);
    }

    [Fact]
    public async Task GroupsMonthlySpendByPaymentSource_LargestFirst_ExcludingOneTimeAndTrials()
    {
        var cardId = Guid.NewGuid();
        var upiId = Guid.NewGuid();
        var thisYear = DateTime.UtcNow.Year;
        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly, paymentSourceId: upiId, paymentSourceLabel: "UPI"),
            RecurringSubscription(30m, BillingCycleType.Monthly, paymentSourceId: cardId, paymentSourceLabel: "HDFC Card"),
            RecurringSubscription(60m, BillingCycleType.Monthly, paymentSourceId: cardId, paymentSourceLabel: "HDFC Card"),
            // Same exclusions as the category breakdown, or "where is my money going" answers with
            // charges that are not being made.
            RecurringSubscription(90m, BillingCycleType.Monthly, paymentSourceId: cardId, paymentSourceLabel: "HDFC Card", isFreeTrial: true),
            OneTimeSubscription(99m, new DateOnly(thisYear, 3, 15)),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(2, result.ByPaymentSource.Count);
        Assert.Equal("HDFC Card", result.ByPaymentSource[0].PaymentSourceLabel);
        Assert.Equal(cardId, result.ByPaymentSource[0].PaymentSourceId);
        Assert.Equal(90m, result.ByPaymentSource[0].MonthlyAmount);
        Assert.Equal("UPI", result.ByPaymentSource[1].PaymentSourceLabel);
        Assert.Equal(30m, result.ByPaymentSource[1].MonthlyAmount);
    }

    [Fact]
    public async Task PaymentSourceBreakdown_CarriesEachSourcesType()
    {
        // The dashboard draws a card, bank or wallet from this; without it every row wore a card.
        var walletId = Guid.NewGuid();
        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly, paymentSourceId: walletId, paymentSourceLabel: "Paytm", paymentSourceType: PaymentSourceType.Wallet),
            RecurringSubscription(10m, BillingCycleType.Monthly),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        Assert.Equal(PaymentSourceType.Wallet, result.ByPaymentSource[0].PaymentSourceType);
        Assert.Null(result.ByPaymentSource[1].PaymentSourceType);
    }

    [Fact]
    public async Task SubscriptionsWithNoPaymentSource_GroupUnderUnassigned()
    {
        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly),
            RecurringSubscription(30m, BillingCycleType.Monthly),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        var unassigned = Assert.Single(result.ByPaymentSource);
        Assert.Null(unassigned.PaymentSourceId);
        Assert.Equal("Unassigned", unassigned.PaymentSourceLabel);
        Assert.Equal(60m, unassigned.MonthlyAmount);
    }

    [Fact]
    public async Task PaymentSourceBreakdown_ConvertsToHomeCurrencyLikeTheTotalsDo()
    {
        // The breakdown must not be a second, native-currency view of the same data: a EUR
        // subscription and a USD one on the same card have to add up in one currency to be
        // comparable at all.
        _fxRateService.SetRate("EUR", "USD", 1.10m);
        var cardId = Guid.NewGuid();
        var subscriptions = new[]
        {
            RecurringSubscription(30m, BillingCycleType.Monthly, currency: "USD", paymentSourceId: cardId, paymentSourceLabel: "HDFC Card"),
            RecurringSubscription(30m, BillingCycleType.Monthly, currency: "EUR", paymentSourceId: cardId, paymentSourceLabel: "HDFC Card"),
        };

        var result = await _calculator.CalculateAsync(subscriptions, "USD");

        var card = Assert.Single(result.ByPaymentSource);
        Assert.Equal(63m, card.MonthlyAmount);
    }

    [Fact]
    public async Task CalculateAsync_ResolvesEveryRateInOneCall_WhateverTheSubscriptionCount()
    {
        // The N+1 this replaced: twenty USD subscriptions used to issue the same query twenty
        // times, on the screen the app opens to.
        _fxRateService.SetRate("USD", "INR", 83m);
        var subscriptions = Enumerable.Range(0, 20)
            .Select(_ => RecurringSubscription(10m, BillingCycleType.Monthly, currency: "USD"))
            .ToList();

        await _calculator.CalculateAsync(subscriptions, "INR");

        // One call, not twenty. There is no per-subscription path left to fall back to.
        Assert.Equal(1, _fxRateService.BatchCalls);
    }

    [Fact]
    public async Task CalculateAsync_AsksForEachCurrencyOnce_AndNotForTheHomeCurrency()
    {
        _fxRateService.SetRate("USD", "INR", 83m);
        _fxRateService.SetRate("EUR", "INR", 90m);

        var subscriptions = new[]
        {
            RecurringSubscription(10m, BillingCycleType.Monthly, currency: "USD"),
            RecurringSubscription(10m, BillingCycleType.Monthly, currency: "USD"),
            RecurringSubscription(10m, BillingCycleType.Monthly, currency: "EUR"),
            // Home currency: converts at 1 and must never be looked up, since no identity row exists.
            RecurringSubscription(10m, BillingCycleType.Monthly, currency: "INR"),
        };

        await _calculator.CalculateAsync(subscriptions, "INR");

        Assert.Equal(["USD", "EUR"], _fxRateService.LastRequestedBaseCurrencies.Order().Reverse());
        Assert.DoesNotContain("INR", _fxRateService.LastRequestedBaseCurrencies);
    }

    [Fact]
    public async Task CalculateAsync_DoesNotAskForInactiveSubscriptionsCurrencies()
    {
        // Inactive rows are skipped for the totals, so fetching their rates would be work done to
        // be thrown away - and could trigger a live provider call for a currency nobody uses.
        _fxRateService.SetRate("USD", "INR", 83m);

        var subscriptions = new[]
        {
            RecurringSubscription(10m, BillingCycleType.Monthly, currency: "USD"),
            RecurringSubscription(10m, BillingCycleType.Monthly, isActive: false, currency: "JPY"),
        };

        await _calculator.CalculateAsync(subscriptions, "INR");

        Assert.DoesNotContain("JPY", _fxRateService.LastRequestedBaseCurrencies);
    }

    [Fact]
    public async Task CalculateAsync_WithASequenceThatCanOnlyBeEnumeratedOnce_StillWorks()
    {
        // The calculator now walks the collection twice - once for currencies, once for amounts -
        // so it must materialize rather than trusting the caller's IEnumerable.
        _fxRateService.SetRate("USD", "INR", 83m);
        var subscriptions = SingleUseSequence(RecurringSubscription(10m, BillingCycleType.Monthly, currency: "USD"));

        var result = await _calculator.CalculateAsync(subscriptions, "INR");

        Assert.Equal(830m, result.Monthly);

        static IEnumerable<SubscriptionDto> SingleUseSequence(params SubscriptionDto[] items)
        {
            var consumed = false;
            return Inner();

            IEnumerable<SubscriptionDto> Inner()
            {
                if (consumed)
                {
                    throw new InvalidOperationException("This sequence has already been enumerated.");
                }

                consumed = true;
                foreach (var item in items)
                {
                    yield return item;
                }
            }
        }
    }

    private sealed class FakeFxRateService : IFxRateService
    {
        private readonly Dictionary<(string BaseCurrency, string TargetCurrency), CachedFxRate> _rates = new();

        public void SetRate(string baseCurrency, string targetCurrency, decimal rate, DateTimeOffset? fetchedAt = null) =>
            _rates[(baseCurrency, targetCurrency)] = new CachedFxRate(rate, fetchedAt ?? DateTimeOffset.UtcNow);

        public Task UpsertRatesAsync(IReadOnlyCollection<ExchangeRate> rates, CancellationToken cancellationToken = default) =>
            Task.CompletedTask;

        /// <summary>How many times the batch was asked. The calculator should need exactly one call, whatever the subscription count.</summary>
        public int BatchCalls { get; private set; }

        /// <summary>The base currencies of the most recent batch, so a test can assert duplicates were collapsed.</summary>
        public IReadOnlyCollection<string> LastRequestedBaseCurrencies { get; private set; } = [];

        public Task<IReadOnlyDictionary<string, CachedFxRate>> GetRatesAsync(
            IReadOnlyCollection<string> baseCurrencies,
            string targetCurrency,
            CancellationToken cancellationToken = default)
        {
            BatchCalls++;

            // Mirrors the real implementation: identity pairs are dropped, the rest deduplicated.
            var wanted = baseCurrencies
                .Where(currency => !string.Equals(currency, targetCurrency, StringComparison.OrdinalIgnoreCase))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            LastRequestedBaseCurrencies = wanted;

            var resolved = new Dictionary<string, CachedFxRate>(StringComparer.OrdinalIgnoreCase);
            foreach (var currency in wanted)
            {
                if (_rates.TryGetValue((currency, targetCurrency), out var rate))
                {
                    resolved[currency] = rate;
                }
            }

            return Task.FromResult<IReadOnlyDictionary<string, CachedFxRate>>(resolved);
        }
    }
}
