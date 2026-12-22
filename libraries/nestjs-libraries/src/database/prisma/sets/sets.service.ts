import { HttpException, Injectable } from '@nestjs/common';
import { SetsRepository } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.repository';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { SetsDto } from '@gitroom/nestjs-libraries/dtos/sets/sets.dto';

@Injectable()
export class SetsService {
  constructor(
    private _setsRepository: SetsRepository,
    private _mediaService: MediaService
  ) {}

  getTotal(orgId: string) {
    return this._setsRepository.getTotal(orgId);
  }

  async getSets(orgId: string) {
    return (await this._setsRepository.getSets(orgId)).map((set) => ({
      ...set,
      content: this.withoutCaptionFiles(set.content),
    }));
  }

  // an id is the set to update; the set of another organization is not
  // found, an id no set has yet makes a new one
  async createSet(orgId: string, body: SetsDto) {
    const owner = body.id
      ? await this._setsRepository.getSetOrganization(body.id)
      : null;
    if (owner && owner.organizationId !== orgId) {
      throw new HttpException(
        { code: 'set_not_found', message: 'Set not found' },
        404
      );
    }
    return this._mediaService.holdMediaCleanup(orgId, () =>
      this._setsRepository.createSet(orgId, {
        ...body,
        content: this.withoutCaptionFiles(body.content),
      })
    );
  }

  // The body of a post request that names a set: every post starts from the
  // settings its channel has in the set, what the request sends wins
  async applySet(orgId: string, { setId, ...body }: any) {
    const set =
      typeof setId === 'string'
        ? await this._setsRepository.getSet(orgId, setId)
        : null;
    if (!set) {
      throw new HttpException(
        { code: 'set_not_found', message: 'Set not found' },
        404
      );
    }

    let content: any = {};
    try {
      content = JSON.parse(this.withoutCaptionFiles(set.content)) || {};
    } catch (e) {
      /** a set without channels **/
    }

    return {
      ...body,
      tags: body.tags ?? content.tags ?? [],
      shortLink: body.shortLink ?? content.shortLink ?? false,
      ...(Array.isArray(body.posts)
        ? {
            posts: body.posts.map((post: any) => {
              const channel = content.posts?.find(
                (p: any) => p?.integration?.id === post?.integration?.id
              );
              if (!channel) {
                throw new HttpException(
                  {
                    code: 'set_channel_not_found',
                    message: `The set has no channel ${post?.integration?.id}`,
                  },
                  400
                );
              }
              // the editor saves a link nobody filled in as "", in a request
              // that means a post without a link preview
              const { url, ...settings } = channel.settings || {};
              return {
                ...post,
                settings: {
                  ...settings,
                  ...(url ? { url } : {}),
                  ...post.settings,
                },
              };
            }),
          }
        : {}),
    };
  }

  // A set is reused for every episode, its captions file belongs to one:
  // only the file is dropped, its language and track name stay
  private withoutCaptionFiles(content: string) {
    try {
      const set = JSON.parse(content);
      if (!Array.isArray(set?.posts)) {
        return content;
      }

      return JSON.stringify({
        ...set,
        posts: set.posts.map((post: any) => {
          if (!post?.settings?.captions) {
            return post;
          }
          const { captions, ...settings } = post.settings;
          return { ...post, settings };
        }),
      });
    } catch (e) {
      return content;
    }
  }

  // only a set of the organization is deleted, any other id is not found
  async deleteSet(orgId: string, id: string) {
    const { count } = await this._setsRepository.deleteSet(orgId, id);
    if (!count) {
      throw new HttpException(
        { code: 'set_not_found', message: 'Set not found' },
        404
      );
    }
    return { id };
  }
} 