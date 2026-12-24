import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { InfiniteWorkflowRegister } from '@gitroom/nestjs-libraries/temporal/infinite.workflow.register';

jest.mock('nestjs-temporal-core', () => ({ TemporalService: class {} }));

describe('InfiniteWorkflowRegister', () => {
  const runCron = process.env.RUN_CRON;

  const setup = (
    terminate = jest.fn().mockResolvedValue(undefined),
    start = jest.fn().mockResolvedValue({})
  ) => {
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
    const started = start.mock.calls.findIndex(
      ([type]) => type === 'mediaCleanupWorkflowV2'
    );
    expect(start.mock.invocationCallOrder[started]).toBeLessThan(
      terminate.mock.invocationCallOrder[0]
    );
  });

  it.each([
    ['upcomingPostsWorkflow', 'upcoming-posts-workflow'],
    ['postMetricsWorkflow', 'post-metrics-workflow'],
    ['chatNotificationsWorkflow', 'chat-notifications-workflow'],
  ])('starts %s even when another one could not start', async (type, id) => {
    const start = jest.fn(async (started: string) => {
      if (started !== type) {
        throw new Error('Temporal is unavailable');
      }
      return {};
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { register } = setup(undefined, start);

    await register.onModuleInit();

    expect(start).toHaveBeenCalledWith(type, {
      workflowId: id,
      taskQueue: 'main',
    });
  });

  it('stops the daily cleanup when the hourly one already runs', async () => {
    const start = jest.fn(async (type: string) => {
      throw new WorkflowExecutionAlreadyStartedError(
        'Workflow execution already started',
        type,
        type
      );
    });
    const { register, terminate } = setup(undefined, start);

    await register.onModuleInit();

    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it('keeps the daily cleanup and says why when the hourly one could not start', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const start = jest.fn(async (type: string) => {
      if (type === 'mediaCleanupWorkflowV2') {
        throw new Error('Temporal is unavailable');
      }
      return {};
    });
    const { register, terminate } = setup(undefined, start);

    await register.onModuleInit();

    expect(terminate).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('media-cleanup-workflow-v2'),
      'Temporal is unavailable'
    );
    error.mockRestore();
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
