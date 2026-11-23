/**
 * Notifications (C9 events, WP-20): delivery of committed events to the inbox and by email,
 * the inbox itself, notification settings and watching repositories. Importing this module
 * registers the delivery handler with defineService.
 */
import { setEventDelivery } from '../service/index.js';
import { deliverEvents } from './deliver.js';

setEventDelivery(deliverEvents);

export {
  EVENT_LABELS,
  NOTIFIABLE_EVENTS,
  OUTSIDE_FIELDS,
  emailTextFor,
  linkFor,
  outsidePayload,
  renderTitle,
} from './catalogue.js';
export { setEventDelivery, type EmittedEvent, type EventDelivery } from '../service/index.js';
export { defaultEnabled, deliverEvents, notify, type NotificationChannel } from './deliver.js';
export { planDeliveries, systemIn, type Delivery, type DeliveryOptions } from './recipients.js';
export {
  countUnreadNotifications,
  getNotificationPreferences,
  getWatchStatus,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  unwatchRepository,
  updateNotificationPreferences,
  watchRepository,
  type ListNotificationsInput,
  type Notification,
  type NotificationPage,
  type NotificationPreference,
  type NotificationPreferences,
  type WatchStatus,
} from './services.js';
