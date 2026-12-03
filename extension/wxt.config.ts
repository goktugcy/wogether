import { defineConfig } from 'wxt';

export default defineConfig({
  manifestVersion: 3,
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: '__MSG_extensionName__',
    description: '__MSG_extensionDescription__',
    default_locale: 'en',
    action: { default_title: '__MSG_extensionName__' },
    minimum_chrome_version: '116',
    permissions: ['storage', 'activeTab'],
    optional_host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'],
    browser_specific_settings: {
      gecko: {
        id: 'watch-together@local.invalid',
        strict_min_version: '140.0',
        data_collection_permissions: { required: ['personalCommunications', 'browsingActivity', 'websiteActivity', 'personallyIdentifyingInfo'] },
      },
    },
  },
});
