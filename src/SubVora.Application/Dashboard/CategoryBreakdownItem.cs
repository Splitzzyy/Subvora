namespace SubVora.Application.Dashboard;

public class CategoryBreakdownItem
{
    public Guid? CategoryId { get; set; }
    public string CategoryName { get; set; } = string.Empty;
    public decimal MonthlyAmount { get; set; }

    /// <summary>The same spend per week and per year, from the annual figure like the headline totals, so a client never derives them.</summary>
    public decimal WeeklyAmount { get; set; }

    public decimal YearlyAmount { get; set; }
}
