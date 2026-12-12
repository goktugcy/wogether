import { defineConfig } from 'wxt';

export default defineConfig({
  manifestVersion: 3,
  modules: ['@wxt-dev/module-react'],
  // Store listing images aren't part of the extension's source code.
  zip: { excludeSources: ['store-assets/**'] },
  manifest: ({ browser }) => ({
    name: '__MSG_extensionName__',
    description: '__MSG_extensionDescription__',
    default_locale: 'en',
    homepage_url: 'https://wogether.live',
    icons: { 16: 'icons/wogether-16.png', 32: 'icons/wogether-32.png', 48: 'icons/wogether-48.png', 96: 'icons/wogether-96.png', 128: 'icons/wogether-128.png' },
    action: { default_title: '__MSG_extensionName__', default_icon: { 16: 'icons/wogether-16.png', 32: 'icons/wogether-32.png' } },
    minimum_chrome_version: '116',
    permissions: ['storage', 'activeTab', 'webNavigation', 'scripting'],
    // The content scripts already carry these sites' warning. Granting them lets an update restore open video tabs.
    host_permissions: ['https://www.netflix.com/*', 'https://www.youtube.com/*', 'https://www.disneyplus.com/*'],
    // Wogether ships without a room server. Each user grants the one server they choose.
    optional_host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'],
    web_accessible_resources: [{
      resources: ['logo.svg', 'avatars/*.webp'], matches: ['https://www.netflix.com/*', 'https://www.youtube.com/*', 'https://www.disneyplus.com/*'],
    }],
    ...browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          // AMO binds this ID to the listing permanently.
          id: 'extension@wogether.live',
          strict_min_version: '142.0',
          // Keep this in step with the privacy notice and docs/store-listing.md. The IP address is declared as location.
          data_collection_permissions: {
            required: [
              'personallyIdentifyingInfo', 'authenticationInfo', 'personalCommunications', 'locationInfo',
              'browsingActivity', 'websiteActivity', 'websiteContent',
            ],
          },
        },
      },
    },
  }),
});
