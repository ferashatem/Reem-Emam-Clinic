import { initializeApp } from 'firebase/app'
import { connectAuthEmulator, getAuth } from 'firebase/auth'
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore'
import { connectStorageEmulator, getStorage } from 'firebase/storage'

export const firebaseConfig = {
  apiKey: "AIzaSyCnjxQyuMAWdUxO_A9M-fxJmn1u2HBmgG8",
  authDomain: "reem-emam.firebaseapp.com",
  // `demo-` projects can never reach a live backend, whatever else is wrong.
  projectId: import.meta.env.VITE_USE_EMULATOR === '1'
    ? import.meta.env.VITE_EMULATOR_PROJECT ?? "demo-reem"
    : "reem-emam",
  storageBucket: import.meta.env.VITE_USE_EMULATOR === '1'
    ? "demo-reem.appspot.com"
    : "reem-emam.firebasestorage.app",
  messagingSenderId: "494781355578",
  appId: "1:494781355578:web:dc0af165a7152583f04703",
  measurementId: "G-9T7V85VMYY"
}

const app = initializeApp(firebaseConfig)

export const auth = getAuth(app)
if (import.meta.env.DEV) {
  auth.settings.appVerificationDisabledForTesting = true
}
/**
 * Plain in-memory Firestore, deliberately.
 *
 * IndexedDB persistence was measured at +21 kB gzipped on the first download —
 * paid by every visitor to the public site, who gets nothing back for it, while
 * the screens that would benefit already hold live queries that keep their own
 * local view. If the dashboard ever moves to its own entry point, it becomes
 * worth turning on there.
 */
export const db = getFirestore(app)
export const storage = getStorage(app)

/**
 * `npm run dev:local` runs the whole dashboard against local emulators. Without
 * the flag, dev mode talks to the clinic's live database — never test on that.
 */
if (import.meta.env.VITE_USE_EMULATOR === '1') {
  connectFirestoreEmulator(db, '127.0.0.1', 8080)
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
  connectStorageEmulator(storage, '127.0.0.1', 9199)
}

export default app
