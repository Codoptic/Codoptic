/**
 * The app manifest the person pastes into Slack's "Create New App, From a manifest" box. Only the scopes and events Tic uses:
 * reading and writing direct messages, mentions in channels, and files. Socket Mode means no request address is needed.
 */
export const SLACK_SCOPES = ['app_mentions:read', 'chat:write', 'im:history', 'im:read', 'im:write', 'files:read', 'files:write'] as const;

export const SLACK_MANIFEST = JSON.stringify({
  display_information: { name: 'Tic', description: 'Your personal assistant on this Mac' },
  features: {
    bot_user: { display_name: 'Tic', always_online: true },
    app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
  },
  oauth_config: { scopes: { bot: [...SLACK_SCOPES] } },
  settings: {
    event_subscriptions: { bot_events: ['app_mention', 'message.im'] },
    interactivity: { is_enabled: true },
    org_deploy_enabled: false,
    socket_mode_enabled: true,
    token_rotation_enabled: false,
  },
}, null, 2);
