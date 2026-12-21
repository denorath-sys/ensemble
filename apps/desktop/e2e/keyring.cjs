// Prints which safe store Electron picked on this computer, then quits. Used by the Linux test job.
const { app, safeStorage } = require('electron')
app.whenReady().then(() => {
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : 'system'
  console.log(`safe store: ${backend}, encryption ${safeStorage.isEncryptionAvailable() ? 'available' : 'not available'}`)
  app.quit()
})
