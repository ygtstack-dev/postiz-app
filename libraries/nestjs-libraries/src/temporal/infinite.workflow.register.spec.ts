import { InfiniteWorkflowRegister } from '@gitroom/nestjs-libraries/temporal/infinite.workflow.register';

jest.mock('nestjs-temporal-core', () => ({ TemporalService: class {} }));

describe('InfiniteWorkflowRegister', () => {
  const runCron = process.env.RUN_CRON;

  const setup = (terminate = jest.fn().mockResolvedValue(undefined)) => {
    const start = jest.fn().mockResolvedValue({});
    const getHandle = jest.fn().mockReturnValue({ terminate });
    const register = new InfiniteWorkflowRegister({
      client: { getRawClient: () => ({ workflow: { start, getHandle } }) },
    } as any);
    return { register, start, getHandle, terminate };
  };

  beforeEach(() => {
    process.env.RUN_CRON = 'true';
  });

  afterEach(() => {
    if (runCron === undefined) {
      delete process.env.RUN_CRON;
    } else {
      process.env.RUN_CRON = runCron;
    }
  });

  it('runs the media cleanup that looks every hour in place of the daily one', async () => {
    const { register, start, getHandle, terminate } = setup();

    await register.onModuleInit();

    expect(start).toHaveBeenCalledWith('mediaCleanupWorkflowV2', {
      workflowId: 'media-cleanup-workflow-v2',
      taskQueue: 'main',
    });
    expect(start).not.toHaveBeenCalledWith(
      'mediaCleanupWorkflow',
      expect.anything()
    );
    expect(getHandle).toHaveBeenCalledWith('media-cleanup-workflow');
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it('starts the hourly cleanup when the daily one is already gone', async () => {
    const { register, start } = setup(
      jest.fn().mockRejectedValue(new Error('workflow not found'))
    );

    await register.onModuleInit();

    expect(start).toHaveBeenCalledWith(
      'mediaCleanupWorkflowV2',
      expect.objectContaining({ workflowId: 'media-cleanup-workflow-v2' })
    );
  });

  it('starts nothing without RUN_CRON', async () => {
    delete process.env.RUN_CRON;
    const { register, start, getHandle } = setup();

    await register.onModuleInit();

    expect(start).not.toHaveBeenCalled();
    expect(getHandle).not.toHaveBeenCalled();
  });
});
