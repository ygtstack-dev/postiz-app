import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { AiSettingsRepository } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.repository';
import { WebhooksRepository } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.repository';

jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));

describe('UsersService.deleteAccount', () => {
  it('removes the keys of the organizations that go with the account, and only theirs', async () => {
    const aiSettings = { updateMany: jest.fn() };
    const webhooks = { updateMany: jest.fn() };
    const deleteAccount = jest.fn();
    const service = new UsersService(
      { deleteAccount } as any,
      {
        getOrgsByUserId: async () => [{ id: 'own' }, { id: 'shared' }],
        getTeam: async () => ({ users: [] as any[] }),
        deleteOrganization: jest.fn(),
        deleteTeamMember: jest.fn(),
      } as any,
      { deleteIntegrationsForAccount: jest.fn() } as any,
      {} as any,
      new AiSettingsRepository({ model: { aiSettings } } as any, {} as any),
      new WebhooksRepository({ model: { webhooks } } as any, {} as any)
    );
    jest
      .spyOn(service, 'getOrgsToDeleteForAccount')
      .mockResolvedValue([{ id: 'own' }] as any);

    await service.deleteAccount('user-1');

    expect(aiSettings.updateMany.mock.calls).toEqual([
      [{ where: { organizationId: 'own' }, data: { apiKey: null } }],
    ]);
    expect(webhooks.updateMany.mock.calls).toEqual([
      [
        {
          where: { organizationId: 'own' },
          data: { secret: null, deletedAt: expect.any(Date) },
        },
      ],
    ]);
    expect(deleteAccount).toHaveBeenCalledWith('user-1');
  });
});
