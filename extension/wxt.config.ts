import { defineConfig } from 'wxt';

export default defineConfig({
  manifestVersion: 3,
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: '__MSG_extensionName__',
    description: '__MSG_extensionDescription__',
    default_locale: 'en',
    icons: { 16: 'icons/wogether-16.png', 32: 'icons/wogether-32.png', 48: 'icons/wogether-48.png', 128: 'icons/wogether-128.png' },
    action: { default_title: '__MSG_extensionName__', default_icon: { 16: 'icons/wogether-16.png', 32: 'icons/wogether-32.png' } },
    minimum_chrome_version: '116',
    permissions: ['storage', 'activeTab', 'webNavigation', 'scripting'],
    // The content scripts already carry these sites' warning. Granting them lets an update restore open video tabs.
    host_permissions: ['https://www.netflix.com/*', 'https://www.youtube.com/*'],
    optional_host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'],
    web_accessible_resources: [{ resources: ['logo.svg'], matches: ['https://www.netflix.com/*', 'https://www.youtube.com/*'] }],
    browser_specific_settings: {
      gecko: {
        // Keep the add-on identity for existing installations and host grants.
        id: 'watch-together@local.invalid',
        strict_min_version: '142.0',
        data_collection_permissions: { required: ['personalCommunications', 'browsingActivity', 'websiteActivity', 'personallyIdentifyingInfo'] },
      },
    },
  },
});
