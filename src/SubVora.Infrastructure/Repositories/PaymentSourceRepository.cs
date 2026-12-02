using Microsoft.EntityFrameworkCore;
using SubVora.Application.PaymentSources;
using SubVora.Domain.Entities;
using SubVora.Infrastructure.Data;

namespace SubVora.Infrastructure.Repositories;

public class PaymentSourceRepository : IPaymentSourceRepository
{
    private readonly AppDbContext _dbContext;

    public PaymentSourceRepository(AppDbContext dbContext)
    {
        _dbContext = dbContext;
    }

    public async Task<IReadOnlyList<PaymentSourceDto>> GetForUserAsync(Guid userId, CancellationToken cancellationToken = default) =>
        await _dbContext.PaymentSources.AsNoTracking()
            .Where(p => p.UserId == userId)
            .OrderBy(p => p.Label)
            .Select(p => new PaymentSourceDto { Id = p.Id, Label = p.Label, SourceType = p.SourceType })
            .ToListAsync(cancellationToken);

    public Task<PaymentSourceDto?> GetByIdAsync(Guid id, Guid userId, CancellationToken cancellationToken = default) =>
        _dbContext.PaymentSources.AsNoTracking()
            .Where(p => p.Id == id && p.UserId == userId)
            .Select(p => new PaymentSourceDto { Id = p.Id, Label = p.Label, SourceType = p.SourceType })
            .SingleOrDefaultAsync(cancellationToken);

    public async Task<PaymentSourceDto> AddAsync(Guid userId, CreatePaymentSourceRequest request, CancellationToken cancellationToken = default)
    {
        var paymentSource = new PaymentSource
        {
            // The controller always fills it in; see PaymentSourcesController.Create.
            Id = request.Id ?? Guid.NewGuid(),
            UserId = userId,
            Label = request.Label,
            SourceType = request.SourceType,
            CreatedAt = DateTimeOffset.UtcNow,
        };
        _dbContext.PaymentSources.Add(paymentSource);
        await _dbContext.SaveChangesAsync(cancellationToken);

        return new PaymentSourceDto { Id = paymentSource.Id, Label = paymentSource.Label, SourceType = paymentSource.SourceType };
    }

    public Task<int> CountForUserAsync(Guid userId, CancellationToken cancellationToken = default) =>
        _dbContext.PaymentSources.CountAsync(p => p.UserId == userId, cancellationToken);

    public Task<bool> ExistsForUserAsync(Guid id, Guid userId, CancellationToken cancellationToken = default) =>
        _dbContext.PaymentSources.AnyAsync(p => p.Id == id && p.UserId == userId, cancellationToken);

    public Task<bool> LabelInUseAsync(Guid userId, string label, Guid? exceptId, CancellationToken cancellationToken = default)
    {
        var normalized = label.Trim().ToLower();
        return _dbContext.PaymentSources.AnyAsync(
            p => p.UserId == userId && p.Id != exceptId && p.Label.Trim().ToLower() == normalized, cancellationToken);
    }

    public async Task<bool> DeleteAsync(Guid id, Guid userId, CancellationToken cancellationToken = default)
    {
        var paymentSource = await _dbContext.PaymentSources
            .SingleOrDefaultAsync(p => p.Id == id && p.UserId == userId, cancellationToken);
        if (paymentSource is null)
        {
            return false;
        }

        _dbContext.PaymentSources.Remove(paymentSource);
        await _dbContext.SaveChangesAsync(cancellationToken);
        return true;
    }

    public async Task<PaymentSourceDto?> UpdateAsync(Guid id, Guid userId, CreatePaymentSourceRequest request, CancellationToken cancellationToken = default)
    {
        var paymentSource = await _dbContext.PaymentSources
            .SingleOrDefaultAsync(p => p.Id == id && p.UserId == userId, cancellationToken);
        if (paymentSource is null)
        {
            return null;
        }

        paymentSource.Label = request.Label;
        paymentSource.SourceType = request.SourceType;
        await _dbContext.SaveChangesAsync(cancellationToken);

        return new PaymentSourceDto { Id = paymentSource.Id, Label = paymentSource.Label, SourceType = paymentSource.SourceType };
    }

    public Task<bool> IsOwnedByUserAsync(Guid paymentSourceId, Guid userId, CancellationToken cancellationToken = default) =>
        _dbContext.PaymentSources.AsNoTracking()
            .AnyAsync(p => p.Id == paymentSourceId && p.UserId == userId, cancellationToken);
}
