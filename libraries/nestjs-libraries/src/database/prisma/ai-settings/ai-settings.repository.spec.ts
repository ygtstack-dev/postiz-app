import { AiSettingsRepository } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.repository';

describe('AiSettingsRepository', () => {
  const setup = (count: number) => {
    const aiUsage = {
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      updateMany: jest.fn().mockResolvedValue({ count }),
    };
    return {
      aiUsage,
      repository: new AiSettingsRepository(
        {} as any,
        { model: { aiUsage } } as any
      ),
    };
  };

  it('compares and adds in one statement, for one organization and month', async () => {
    const { repository, aiUsage } = setup(1);

    expect(await repository.book('org-1', '2026-12', 300, 1000)).toBe(true);

    expect(aiUsage.createMany).toHaveBeenCalledWith({
      data: [{ organizationId: 'org-1', month: '2026-12' }],
      skipDuplicates: true,
    });
    expect(aiUsage.updateMany).toHaveBeenCalledTimes(1);
    expect(aiUsage.updateMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        month: '2026-12',
        spent: { lte: 700 },
      },
      data: { spent: { increment: 300 } },
    });
  });

  it('has no room when the statement changed nothing', async () => {
    const { repository } = setup(0);

    expect(await repository.book('org-1', '2026-12', 300, 1000)).toBe(false);
  });

  it('corrects one organization and month', async () => {
    const { repository, aiUsage } = setup(1);

    await repository.settle('org-1', '2026-12', -200);

    expect(aiUsage.updateMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', month: '2026-12' },
      data: { spent: { increment: -200 } },
    });
  });
});
