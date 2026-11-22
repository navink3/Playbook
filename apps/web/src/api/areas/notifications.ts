/**
 * The inbox, notification settings and watching (C9 Notifications) to core/notifications
 * (WP-20). Everything is the caller's own, in the organisation they act in; AI agents are refused
 * by the services (C7).
 */
import {
  getNotificationPreferences,
  listNotifications,
  markNotificationRead,
  unwatchRepository,
  updateNotificationPreferences,
  watchRepository,
} from '@hub/core';
import { operations } from '../types';

export const notificationOperations = operations({
  listNotifications: {
    handle: ({ db, actor, query, options }) =>
      listNotifications(
        db,
        actor,
        {
          ...(query.unread !== undefined ? { unread: query.unread } : {}),
          ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
          ...(query.limit !== undefined ? { limit: query.limit } : {}),
        },
        options,
      ),
  },

  markNotificationRead: {
    handle: async ({ db, actor, path, options }) => {
      await markNotificationRead(db, actor, { notificationId: path.notificationId }, options);
      return null;
    },
  },

  getNotificationPreferences: {
    handle: ({ db, actor, options }) => getNotificationPreferences(db, actor, {}, options),
  },

  updateNotificationPreferences: {
    handle: ({ db, actor, body, options }) =>
      updateNotificationPreferences(db, actor, body, options),
  },

  watchRepository: {
    handle: async ({ db, actor, path, options }) => {
      await watchRepository(db, actor, { repositoryId: path.repositoryId }, options);
      return null;
    },
  },

  unwatchRepository: {
    handle: async ({ db, actor, path, options }) => {
      await unwatchRepository(db, actor, { repositoryId: path.repositoryId }, options);
      return null;
    },
  },
});
