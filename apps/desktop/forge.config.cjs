module.exports = {
  packagerConfig: {
    asar: true,
    executableName: 'gtm-tracking-agent',
    appBundleId: 'app.gtmtrackingagent.desktop',
    name: 'GTM Tracking Agent',
  },
  rebuildConfig: {},
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      config: {
        // Squirrel no admite espacios en el nombre del paquete.
        name: 'GtmTrackingAgent',
        authors: 'GTM Tracking Agent contributors',
        description: 'Aplicación de escritorio que crea, valida y publica el seguimiento web en Google Tag Manager y GA4.',
        setupExe: 'GTM-Tracking-Agent-Setup.exe',
        noMsi: true,
      },
    },
  ],
};
