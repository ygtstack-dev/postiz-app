import { Integration } from '@prisma/client';

export interface ClientInformation {
  client_id: string;
  client_secret: string;
  instanceUrl: string;
}
export interface IAuthenticator {
  authenticate(
    params: {
      code: string;
      codeVerifier: string;
      refresh?: string;
    },
    clientInformation?: ClientInformation
  ): Promise<AuthTokenDetails | string>;
  refreshToken(refreshToken: string): Promise<AuthTokenDetails>;
  reConnect?(
    id: string,
    requiredId: string,
    accessToken: string
  ): Promise<Omit<AuthTokenDetails, 'refreshToken' | 'expiresIn'>>;
  generateAuthUrl(
    clientInformation?: ClientInformation
  ): Promise<GenerateAuthUrlResponse>;
  analytics?(
    id: string,
    accessToken: string,
    date: number,
    offset?: number // Days to move the window back: offset = date loads the previous period
  ): Promise<AnalyticsData[]>;
  analyticsPreviousPeriod?: boolean; // analytics() honors `offset`, so the previous period is loaded for comparison
  analyticsDays?(): number[]; // Date ranges (in days) analytics() supports, empty hides the channel analytics
  postAnalytics?(
    integrationId: string,
    accessToken: string,
    postId: string,
    fromDate: number,
    integration?: Integration
  ): Promise<AnalyticsData[]>;
  delayedAnalyticsHours?: number; // How long after a period delayedPostAnalytics has its numbers
  delayedPostAnalytics?(
    accessToken: string,
    postId: string,
    from: Date,
    to: Date,
    integration: Integration
  ): Promise<{ metrics: AnalyticsData[]; missing: boolean }>; // The metrics postAnalytics marks as `delayed` and others the platform only has days later, for the days between two dates; missing when some of them are still to come
  resolveReleaseId?(
    accessToken: string,
    releaseId: string,
    integration: Integration,
    settings: any,
    releaseURL: string
  ): Promise<
    | { postId: string; releaseURL: string }
    | { pending: true }
    | { unavailable: true }
    | undefined
  >; // Final id + URL to persist when the stored releaseId is still a publish id, pending when the platform has no final id yet, unavailable when the post will never get one, undefined when nothing to resolve
  releaseUrl?(
    accessToken: string,
    releaseId: string,
    integration: Integration
  ): Promise<string | undefined>; // URL of a post the user connected by hand
  uploadCaptions?(
    accessToken: string,
    videoId: string,
    captions: { srt: string; language: string; name?: string },
    integration: Integration
  ): Promise<'uploaded' | 'exists'>; // Adds an SRT caption track to a published video, 'exists' when its language already has one; throws when the platform refuses it
  checkChannel?(
    accessToken: string,
    integration: Integration
  ): Promise<void>; // Asks the platform whether it still accepts the channel, read only; throws RefreshToken or Disconnect when it does not and any other error when it could not tell
  changeNickname?(
    id: string,
    accessToken: string,
    name: string
  ): Promise<{ name: string }>;
  changeProfilePicture?(
    id: string,
    accessToken: string,
    url: string
  ): Promise<{ url: string }>;
  missing?(
    id: string,
    accessToken: string
  ): Promise<{ id: string; url: string }[]>;
  channelVideos?(
    id: string,
    accessToken: string,
    days: number
  ): Promise<ChannelVideo[]>; // The videos the channel published in the last `days`, newest first, whoever published them; read only
  viewerCountries?(
    id: string,
    accessToken: string,
    days: number
  ): Promise<ViewerCountry[]>; // Where the viewers of the channel were in the last `days`, most views first, without the views whose country is not known; read only
  viewerSources?(
    id: string,
    accessToken: string,
    days: number
  ): Promise<ViewerSource[]>; // What led the viewers to the videos of the channel in the last `days`, most views first; read only
  viewerSearches?(
    id: string,
    accessToken: string,
    days: number
  ): Promise<ViewerSearch[]>; // The words they searched for on the platform, for a provider with viewerSources; read only
  videoUrlAt?(videoId: string, second: number): string; // The address of a published video that starts at a whole second of it
  channelComments?(
    id: string,
    accessToken: string,
    integration: Integration
  ): Promise<ChannelComment[]>; // The newest comments under the posts of the channel with their replies, whoever published the posts; read only
  replyToComment?(
    accessToken: string,
    commentId: string,
    message: string
  ): Promise<{ id: string }>; // A public reply of the channel under a comment of channelComments, sent once (fetchOnce)
  hideComment?(
    accessToken: string,
    commentId: string,
    hidden: boolean
  ): Promise<void>; // Takes a comment of a viewer out of the public view, or back into it. A way that cannot be undone is not one
  sendNotification?(accessToken: string, text: string): Promise<void>; // A short plain text to the chat of the channel, for its own people. Sent once: throws UnknownOutcome when the platform may have it, any other error when it surely does not
  videoTexts?(accessToken: string, videoId: string): Promise<VideoTexts>; // The title and the description a published video has now
  videoCaptions?(
    accessToken: string,
    videoId: string,
    language: string
  ): Promise<string>; // The SRT captions somebody added to a published video, empty when there are only automatic ones
  addVideoLanguage?(
    accessToken: string,
    videoId: string,
    from: string,
    texts: { language: string; title: string; description: string }
  ): Promise<void>; // Shows a published video with these texts to viewers of a language and keeps its other languages; `from` is the language of its own texts when the platform does not know it
  changeVideoCover?(
    accessToken: string,
    videoId: string,
    cover: string
  ): Promise<void>;
}

export interface ChannelReply {
  id: string;
  text: string;
  author: string; // Empty when the platform does not say who
  createdAt: string; // ISO
  own: boolean; // Written by the channel itself
  hidden?: boolean; // Out of the public view, only when the platform still lists it
}

export interface ChannelComment extends ChannelReply {
  url: string | null;
  canReply: boolean;
  post: { title: string; url: string | null };
  replies: ChannelReply[]; // Oldest first
}

export interface VideoTexts {
  title: string;
  description: string;
  language: string; // Of these texts, empty when the platform does not know it
  languageFixed: boolean; // The channel set it on the platform, and only changes it there
  languages: string[]; // The other languages it has texts in
  maxTitle: number; // Characters the platform takes for a title
  maxDescriptionBytes: number;
}

// A video of a channel with its lifetime counts, null where the platform
// gave no value
export interface ChannelVideo {
  id: string;
  title: string; // The first 150 characters
  create_time: string | null; // ISO
  duration: number | null; // Seconds
  share_url: string | null;
  cover_image_url: string | null;
  view_count: number | null;
  like_count: number | null;
  comment_count: number | null;
  share_count: number | null;
}

export interface ViewerCountry {
  country: string; // ISO 3166-1 alpha-2
  views: number;
  minutesWatched: number;
  averageWatched: number; // Of a video, 0-1
}

export interface ViewerSource {
  label: string; // In English, the page translates it like the labels of the metrics
  views: number;
  minutesWatched: number;
}

export interface ViewerSearch {
  text: string;
  views: number;
}

export interface AnalyticsBreakdown {
  label: string; // The dimension, e.g. 'Content type'
  values: Array<{ label: string; total: string }>;
}

export interface AnalyticsData {
  key?: string; // Machine-readable name of the metric, the same on every platform that has it (views, average_watch_time_seconds...)
  label: string;
  data: Array<{ total: string; date: string }>;
  percentageChange: number;
  average?: boolean; // averaged instead of summed, and shown with a %
  ratio?: boolean; // The values are 0-1 ratios, shown as percentages
  notDaily?: boolean; // The points are not one per day (e.g. a start and an end value): the period total is shown, never charted
  aggregation?: 'sum' | 'average' | 'latest'; // How the daily points make the period value: sum (default), average (daily unique counts like reach) or latest (levels like total followers)
  breakdowns?: AnalyticsBreakdown[]; // The metric split by a dimension (content type, reaction...), shown inside its card
  total?: string; // The period value, set by the analytics service from data and aggregation
  previous?: { total: string; from: string; to: string }; // The same metric over the previous period of the same length, when the provider loads it
  curve?: Array<{ position: number; value: number }>; // Values along a video, position 0-1 of its length (audience retention): drawn as a line, data stays empty
  curveSeconds?: number; // Length of the video, so a position of the curve can be shown as a time
  delayed?: boolean; // The platform is days behind with it, the value of a new post is not final
}


export type GenerateAuthUrlResponse = {
  url: string;
  codeVerifier: string;
  state: string;
};

export type AuthTokenDetails = {
  id: string;
  name: string;
  error?: string;
  accessToken: string; // The obtained access token
  refreshToken?: string; // The refresh token, if applicable
  expiresIn?: number; // The duration in seconds for which the access token is valid
  picture?: string;
  username: string;
  scopes?: string[]; // The permissions the user granted, when the platform reports them
  additionalSettings?: {
    title: string;
    description: string;
    type: 'checkbox' | 'text' | 'textarea';
    value: any;
    regex?: string;
  }[];
};

export interface ISocialMediaIntegration {
  post(
    id: string,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]>; // Schedules a new post

  postPending?(
    id: string,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]>; // Like `post`, but may return a `pending` response the workflow resolves via checkPostStatus / finalizePost

  comment?(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]>; // Schedules a new post
}

export type ProviderFeaturePage =
  | 'calendar'
  | 'analytics'
  | 'automations'
  | 'comments';

export type ProviderFeature = {
  key: string;
  title: string;
  description: string;
  scopes: string[];
  // the pages that suggest a reconnect to a channel missing this feature (the
  // calendar suggests every feature); none for a feature every channel was
  // connected with
  pages?: ProviderFeaturePage[];
};

export type PostResponse = {
  id: string; // The db internal id of the post
  postId: string; // The ID of the scheduled post returned by the platform
  releaseURL: string; // The URL of the post on the platform
  status: string; // Status of the operation or initial post status, 'pending' means the workflow must poll checkPostStatus
  pendingData?: any; // Opaque provider state used by checkPostStatus / finalizePost, never inspected by generic code
  note?: string; // Something the user should know about a published post, saved on it
};

// Returned by checkPostStatus / finalizePost:
// 'pending' - the platform is still processing, poll again later
// 'ready' - processing is done, the workflow must call finalizePost to run the remaining mutations
// 'completed' - the post is fully published
//
// Contract: once finalizePost's mutations have actually gone through on the
// platform, checkPostStatus must return 'completed' - never 'ready' again -
// otherwise a finalizePost retry after an unknown-outcome failure would re-run
// the mutations and duplicate the post. The only exception: when finalizePost's
// mutation is idempotent (like setting a thumbnail), returning 'ready' again is
// allowed, since re-running it cannot duplicate anything.
export type PendingCheckResponse =
  | { status: 'pending'; pendingData: any }
  | { status: 'ready'; pendingData: any }
  | { status: 'completed'; postId: string; releaseURL: string; note?: string };

export type PostDetails<T = any> = {
  id: string;
  message: string;
  settings: T;
  media?: MediaContent[];
  poll?: PollDetails;
};

export type PollDetails = {
  options: string[]; // Array of poll options
  duration: number; // Duration in hours for which the poll will be active
};

export type MediaContent = {
  type: 'image' | 'video'; // Type of the media content
  path: string;
  alt?: string;
  thumbnail?: string;
  thumbnailTimestamp?: number;
};

export type FetchPageInformationResult = {
  id: string;
  name: string;
  access_token: string;
  picture: string;
  username: string;
};

export interface SocialProvider
  extends IAuthenticator,
    ISocialMediaIntegration {
  identifier: string;
  refreshWait?: boolean;
  // A token rejected by finalizePost means its mutation did not run (it makes
  // one mutating call): the post activity then refreshes the token and repeats
  // finalizePost itself. Without it the workflow refreshes and goes back to
  // checkPostStatus, which for an arm -> confirm -> publish provider finds the
  // confirmed attempt and stops with a false "may have already published".
  // Never set it when finalizePost can throw RefreshToken after a mutation
  // that cannot be repeated.
  refreshRepeat?: boolean;
  convertToJPEG?: boolean;
  stripLinks?: (settings?: any) => boolean;
  // posts without media publish settings.url as a link preview card, so the
  // organization's automatic link preview fills it from the post text
  autoLinkPreview?: boolean;
  // the link a post without autoLinkPreview still publishes as a card
  linkPreviewUrl?: (settings?: any) => string | undefined;
  refreshCron?: boolean;
  // The token is never refreshed before an analytics / missing call: it
  // cannot be refreshed and does not expire on its stored expiration date,
  // or those calls don't use it
  noRefreshBeforeCall?: boolean;
  // Language first offered when captions are added to a published video, in
  // the format the platform takes for uploadCaptions
  captionsLanguage?: string;
  // What the platform takes for texts written from the captions of a video:
  // the characters of a title, and the chapters it reads from the description.
  // The first of them starts at 0, `seconds` is the shortest one
  videoTextRules?: {
    maxTitle: number;
    chapters: { min: number; seconds: number };
  };
  // The longest text the platform takes for replyToComment
  replyMaxLength?: number;
  refreshErrorMessage?(err: any): string | undefined;
  dto?: any;
  maxLength: (additionalSettings?: any, settings?: any) => number;
  checkValidity(
    posts: Array<{ path: string; thumbnail?: string; alt?: string }[]>,
    settings: any,
    additionalSettings: any[]
  ): Promise<string | true>;
  checkPostStatus(
    accessToken: string,
    pendingData: any,
    integration: Integration
  ): Promise<PendingCheckResponse>;
  migrationMatch(
    auth: Pick<AuthTokenDetails, 'id' | 'username'>,
    integration: Omit<Integration, 'token' | 'refreshToken'>
  ): boolean;
  finalizePost(
    accessToken: string,
    pendingData: any,
    integration: Integration
  ): Promise<PendingCheckResponse>;
  isWeb3?: boolean;
  isChromeExtension?: boolean;
  extensionCookies?: { name: string; domain: string }[];
  editor: 'none' | 'normal' | 'markdown' | 'html';
  inlineImages?: (settings?: any) => boolean;
  customFields?: () => Promise<
    {
      key: string;
      label: string;
      defaultValue?: string;
      validation: string;
      type: 'text' | 'password';
      hint?: string;
    }[]
  >;
  name: string;
  toolTip?: string;
  oneTimeToken?: boolean;
  isBetweenSteps: boolean;
  // several pages of one login can be picked at once, each saved as a channel
  multiAdd?: boolean;
  pageRequiredToPost?: boolean;
  isPageId?: (internalId: string) => boolean;
  scopes: string[];
  // Asked for at connect only when automations are on (see requestedScopes),
  // never required: a connect without them still works
  optionalScopes?: string[];
  // What a channel connected without a feature's scopes misses: it keeps
  // working and is offered a reconnect (see IntegrationService.missingFeatures)
  features?: ProviderFeature[];
  externalUrl?: (
    url: string
  ) => Promise<{ client_id: string; client_secret: string }>;
  mention?: (
    token: string,
    data: { query: string },
    id: string,
    integration: Integration
  ) => Promise<
    | { id: string; label: string; image: string; doNotCache?: boolean }[]
    | { none: true }
  >;
  mentionFormat?(idOrHandle: string, name: string): string;
  fetchPageInformation?(
    accessToken: string,
    data: any
  ): Promise<FetchPageInformationResult>;
  // Automations: the platform webhooks of comments and messages
  grantedScopes?(integration: Integration): Promise<string[] | undefined>; // The permissions the channel's token has now, asked from the platform: fills them for channels connected before they were saved
  automationWebhookGroup?: string; // Providers with the same group share one webhook callback and take each other's deliveries, so they must read the same payload format (Meta apps have a single Instagram callback for Facebook Login and Instagram Login)
  automationVerification?(
    request: AutomationWebhookRequest
  ): Promise<string | boolean>; // GET: the challenge to answer or false, POST: whether the signature is valid
  automationEvents?(payload: any): AutomationEvent[]; // Every comment and message of one webhook delivery
  subscribeToAutomations?(integration: Integration): Promise<void>; // Without it the platform sends no webhook for this channel
  automationCommentExists?(
    integration: Integration,
    comment: AutomationComment
  ): Promise<boolean>; // Asked before answering: the comment is still there, from that person, on that post and recent. A forged or replayed webhook is never answered
}

export interface AutomationWebhookRequest {
  method: string;
  query: Record<string, any>;
  headers: Record<string, any>;
  body?: any;
  rawBody?: Buffer;
}

export type AutomationEvent =
  | {
      type: 'comment';
      accountId: string; // The channel's internalId
      postIds: string[]; // The releaseIds the commented post can be stored with
      commentId: string;
      senderId: string;
      senderName?: string;
      text: string;
    }
  | {
      type: 'message';
      accountId: string;
      senderId: string;
      text: string;
    };

export interface AutomationComment {
  id: string;
  postId: string;
  senderId: string;
}
