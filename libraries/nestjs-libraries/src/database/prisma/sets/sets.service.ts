import { HttpException, Injectable } from '@nestjs/common';
import { SetsRepository } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.repository';
import { SetsDto } from '@gitroom/nestjs-libraries/dtos/sets/sets.dto';

@Injectable()
export class SetsService {
  constructor(private _setsRepository: SetsRepository) {}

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
    return this._setsRepository.createSet(orgId, {
      ...body,
      content: this.withoutCaptionFiles(body.content),
    });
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