import { initializeApp, getApps } from 'firebase/app'
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  inMemoryPersistence,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signOut,
} from 'firebase/auth'
import {
  collection,
  connectFirestoreEmulator,
  doc,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  query,
  limit,
} from 'firebase/firestore'
import { accessGrantSchema } from '@yamabiko/domain'

type Status = {
  state: string
  reservedCount: number
  dailyInboundLimit: number
  pauseEventId: string | null
  version: number
}
export function useWorkspace() {
  const config = useRuntimeConfig().public
  const state = ref('未ログイン')
  const role = ref<string | null>(null)
  const loggedIn = ref(false)
  const busy = ref(false)
  const error = ref('')
  const status = ref<Status | null>(null)
  const inquiries = ref<{ id: string; subject: string }[]>([])
  const mode = config.firebaseMode
  const enabled = mode === 'emulator' || mode === 'firebase'
  let generation = 0
  let stopGrant = () => {}
  let stopStatus = () => {}
  let stopInquiries = () => {}
  const clearData = () => {
    stopStatus()
    stopInquiries()
    role.value = null
    status.value = null
    inquiries.value = []
  }
  if (!enabled)
    return {
      state,
      role,
      loggedIn,
      busy,
      error,
      status,
      inquiries,
      enabled,
      login: async () => {},
      logout: async () => {},
      resume: async () => {},
    }
  const emulator = mode === 'emulator'
  if (
    emulator &&
    !['localhost', '127.0.0.1'].includes(window.location.hostname)
  )
    throw new Error('EMULATOR_REQUIRES_LOCALHOST')
  if (
    !emulator &&
    (!config.firebaseApiKey ||
      !config.firebaseProjectId ||
      !config.firebaseAuthDomain)
  )
    throw new Error('FIREBASE_CONFIG_REQUIRED')
  const existingApp = getApps().find((app) => app.name === 'workspace')
  const app =
    existingApp ??
    initializeApp(
      emulator
        ? {
            apiKey: 'demo-key',
            projectId: 'demo-yamabiko',
            authDomain: 'localhost',
          }
        : {
            apiKey: config.firebaseApiKey,
            projectId: config.firebaseProjectId,
            authDomain: config.firebaseAuthDomain,
          },
      'workspace',
    )
  const db = existingApp
    ? getFirestore(app)
    : initializeFirestore(app, { localCache: memoryLocalCache() })
  const auth = getAuth(app)
  if (emulator && !existingApp) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', {
      disableWarnings: true,
    })
    connectFirestoreEmulator(db, '127.0.0.1', 8080)
  }
  const persistence = setPersistence(auth, inMemoryPersistence)
  const stopAuth = onAuthStateChanged(auth, async (user) => {
    const current = ++generation
    stopGrant()
    clearData()
    loggedIn.value = !!user
    state.value = user ? '権限を確認中' : '未ログイン'
    if (
      !user?.email ||
      !user.emailVerified ||
      !user.providerData.some(
        (provider) => provider.providerId === 'google.com',
      )
    ) {
      if (user) state.value = '確認済みのGoogleアカウントが必要です'
      return
    }
    const grantRef = doc(db, 'access', user.email)
    try {
      const auditRef = doc(collection(db, 'auditEvents'))
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(grantRef)
        const parsed = accessGrantSchema.safeParse(snap.data())
        if (
          !parsed.success ||
          !parsed.data.active ||
          parsed.data.boundUid !== null
        )
          return
        tx.update(grantRef, {
          boundUid: user.uid,
          version: parsed.data.version + 1,
          updatedAt: serverTimestamp(),
          lastAuditId: auditRef.id,
        })
        tx.set(auditRef, {
          action: 'BIND_ACCESS',
          actorUid: user.uid,
          target: grantRef.path,
          beforeVersion: parsed.data.version,
          afterVersion: parsed.data.version + 1,
          at: serverTimestamp(),
        })
      })
      if (current !== generation) return
      stopGrant = onSnapshot(
        grantRef,
        (snap) => {
          if (current !== generation) return
          clearData()
          const grant = accessGrantSchema.safeParse(snap.data())
          if (
            !grant.success ||
            !grant.data.active ||
            grant.data.boundUid !== user.uid
          ) {
            state.value = '利用権限がありません'
            return
          }
          role.value = grant.data.role
          state.value = 'ログイン済み'
          stopStatus = onSnapshot(
            doc(db, 'systemStatus', 'inbound'),
            (view) => {
              if (current !== generation || !role.value) return
              const data = view.data()
              status.value =
                data &&
                typeof data.state === 'string' &&
                typeof data.reservedCount === 'number' &&
                typeof data.dailyInboundLimit === 'number' &&
                typeof data.version === 'number'
                  ? {
                      state: data.state,
                      reservedCount: data.reservedCount,
                      dailyInboundLimit: data.dailyInboundLimit,
                      version: data.version,
                      pauseEventId:
                        typeof data.pauseEventId === 'string'
                          ? data.pauseEventId
                          : null,
                    }
                  : null
            },
            () => {
              clearData()
              state.value = 'データを取得できません'
            },
          )
          stopInquiries = onSnapshot(
            query(collection(db, 'inquiries'), limit(50)),
            (view) => {
              if (current !== generation || !role.value) return
              inquiries.value = view.docs.map((entry) => ({
                id: entry.id,
                subject:
                  typeof entry.data().subject === 'string'
                    ? entry.data().subject
                    : '件名なし',
              }))
            },
            () => {
              clearData()
              state.value = 'データを取得できません'
            },
          )
        },
        () => {
          clearData()
          state.value = '権限を確認できません'
        },
      )
    } catch {
      if (current === generation) {
        clearData()
        state.value = '権限を確認できません'
      }
    }
  })
  onScopeDispose(() => {
    generation++
    stopAuth()
    stopGrant()
    clearData()
  })
  const login = async () => {
    busy.value = true
    error.value = ''
    try {
      await persistence
      await signInWithPopup(auth, new GoogleAuthProvider())
    } catch {
      error.value = 'ログインできませんでした。もう一度お試しください。'
    } finally {
      busy.value = false
    }
  }
  const logout = async () => {
    generation++
    stopGrant()
    clearData()
    await signOut(auth)
  }
  const resume = async (reason: string, resumeMode: 'BACKLOG' | 'SKIP') => {
    if (
      busy.value ||
      role.value !== 'ADMIN' ||
      !auth.currentUser ||
      !status.value?.pauseEventId ||
      !reason.trim()
    )
      return
    busy.value = true
    error.value = ''
    try {
      await setDoc(doc(collection(db, 'controlRequests')), {
        actorUid: auth.currentUser.uid,
        actorEmail: auth.currentUser.email,
        action: 'RESUME',
        pauseEventId: status.value.pauseEventId,
        expectedVersion: status.value.version,
        resumeMode,
        reason: reason.trim(),
        state: 'REQUESTED',
        createdAt: serverTimestamp(),
      })
      error.value = '再開依頼を保存しました。ワーカーの適用待ちです。'
    } catch {
      error.value =
        '再開依頼を保存できませんでした。権限と停止状態を確認してください。'
    } finally {
      busy.value = false
    }
  }
  return {
    state,
    role,
    loggedIn,
    busy,
    error,
    status,
    inquiries,
    enabled,
    login,
    logout,
    resume,
  }
}
