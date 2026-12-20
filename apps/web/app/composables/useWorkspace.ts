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
  getDoc,
  initializeFirestore,
  memoryLocalCache,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  query,
  limit,
  Timestamp,
  where,
} from 'firebase/firestore'
import {
  accessGrantSchema,
  classificationSchema,
  replyDraftSchema,
  autoReplyTemplateSchema,
  type AutoReplyTemplate,
  type ReplyDraftInput,
  type Classification,
} from '@yamabiko/domain'

type Status = {
  state: string
  reservedCount: number
  dailyInboundLimit: number
  pauseEventId: string | null
  version: number
}

type Inquiry = {
  id: string
  subject: string
  version: number | null
  senderName: string
  senderEmail: string
  category: string
  status: string
  summary: string
  autoReplyState: string
  needsReview: boolean
  reviewReasons: string[]
  firstReceivedAt: Date | null
}

type Message = {
  id: string
  direction: string
  subject: string
  textBody: string
  internalDate: Date | null
  aiResult: Classification | null
  reviewReason: string | null
}

function toDate(value: unknown): Date | null {
  if (value instanceof Timestamp) return value.toDate()
  if (value instanceof Date) return value
  return null
}

export function useWorkspace() {
  const config = useRuntimeConfig().public
  const state = ref('未ログイン')
  const role = ref<string | null>(null)
  const loggedIn = ref(false)
  const busy = ref(false)
  const error = ref('')
  const status = ref<Status | null>(null)
  const inquiries = ref<Inquiry[]>([])
  const selectedInquiryId = ref<string | null>(null)
  const messages = ref<Message[]>([])
  const mode = config.firebaseMode
  const enabled = mode === 'emulator' || mode === 'firebase'
  let generation = 0
  let stopGrant = () => {}
  let stopStatus = () => {}
  let stopInquiries = () => {}
  let stopMessages = () => {}
  const clearData = () => {
    stopStatus()
    stopInquiries()
    stopMessages()
    role.value = null
    status.value = null
    inquiries.value = []
    selectedInquiryId.value = null
    messages.value = []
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
      selectedInquiryId,
      messages,
      enabled,
      login: async () => {},
      logout: async () => {},
      resume: async () => {},
      selectInquiry: () => {},
      loadAutoReplyTemplate: async () => null,
      saveAutoReplyTemplate: async () => {
        throw new Error('接続は無効です')
      },
      loadDraft: async () => null,
      saveDraft: async () => {
        throw new Error('接続は無効です')
      },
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
              inquiries.value = view.docs.map((entry) => {
                const data = entry.data()
                return {
                  id: entry.id,
                  version:
                    Number.isSafeInteger(data.version) && data.version > 0
                      ? data.version
                      : null,
                  subject:
                    typeof data.subject === 'string'
                      ? data.subject
                      : '件名なし',
                  senderName:
                    typeof data.senderName === 'string' ? data.senderName : '',
                  senderEmail:
                    typeof data.senderEmail === 'string'
                      ? data.senderEmail
                      : '',
                  category:
                    typeof data.category === 'string'
                      ? data.category
                      : 'UNKNOWN',
                  status: typeof data.status === 'string' ? data.status : 'NEW',
                  summary: typeof data.summary === 'string' ? data.summary : '',
                  autoReplyState:
                    typeof data.autoReplyState === 'string'
                      ? data.autoReplyState
                      : 'NOT_REQUESTED',
                  needsReview: data.needsReview === true,
                  reviewReasons: Array.isArray(data.reviewReasons)
                    ? data.reviewReasons.filter(
                        (reason): reason is string =>
                          typeof reason === 'string',
                      )
                    : [],
                  firstReceivedAt: toDate(data.firstReceivedAt),
                }
              })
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
  const loadAutoReplyTemplate = async () => {
    if (role.value !== 'ADMIN') throw new Error('NOT_ADMIN')
    const snap = await getDoc(doc(db, 'settings', 'autoReply'))
    return snap.exists() ? autoReplyTemplateSchema.parse(snap.data()) : null
  }
  const saveAutoReplyTemplate = async (value: AutoReplyTemplate) => {
    if (role.value !== 'ADMIN' || !auth.currentUser)
      throw new Error('NOT_ADMIN')
    const template = autoReplyTemplateSchema.parse(value)
    const ref = doc(db, 'settings', 'autoReply')
    const audit = doc(collection(db, 'auditEvents'))
    const uid = auth.currentUser.uid
    await runTransaction(db, async (tx) => {
      const current = await tx.get(ref)
      const previous = current.exists()
        ? autoReplyTemplateSchema.parse(current.data())
        : null
      if (template.version !== (previous?.version ?? 0) + 1)
        throw new Error('TEMPLATE_CONFLICT')
      tx.set(ref, {
        ...template,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
        lastAuditId: audit.id,
      })
      tx.set(audit, {
        action: 'UPDATE_AUTO_REPLY_TEMPLATE',
        actorUid: uid,
        target: 'settings/autoReply',
        beforeVersion: template.version - 1,
        afterVersion: template.version,
        at: serverTimestamp(),
      })
    })
  }
  const loadDraft = async (id: string) => {
    const user = auth.currentUser
    if (!user || !['ADMIN', 'OPERATOR'].includes(role.value ?? ''))
      throw new Error('下書きの利用権限がありません')
    const snap = await getDoc(doc(db, 'drafts', `${user.uid}_${id}`))
    return snap.exists() ? replyDraftSchema.parse(snap.data()) : null
  }
  const saveDraft = async (id: string, input: ReplyDraftInput) => {
    const user = auth.currentUser
    if (!user || !['ADMIN', 'OPERATOR'].includes(role.value ?? ''))
      throw new Error('下書きの利用権限がありません')
    const ref = doc(db, 'drafts', `${user.uid}_${id}`)
    const audit = doc(collection(db, 'auditEvents'))
    await runTransaction(db, async (tx) => {
      const [current, inquiry] = await Promise.all([
        tx.get(ref),
        tx.get(doc(db, 'inquiries', id)),
      ])
      const previous = current.exists()
        ? replyDraftSchema.parse(current.data())
        : null
      if ((previous?.revision ?? 0) !== input.revision)
        throw new Error(
          '別の画面で下書きが更新されています。再読込して確認してください。',
        )
      if (inquiry.data()?.version !== input.baseVersion)
        throw new Error(
          '新しいやり取りがあります。内容を確認してから保存してください。',
        )
      const draft = replyDraftSchema.parse({
        ...input,
        ownerUid: user.uid,
        inquiryId: id,
        revision: input.revision + 1,
      })
      tx.set(ref, {
        ...draft,
        updatedAt: serverTimestamp(),
        lastAuditId: audit.id,
      })
      tx.set(audit, {
        action: 'SAVE_DRAFT',
        actorUid: user.uid,
        target: ref.path,
        beforeVersion: input.revision,
        afterVersion: draft.revision,
        at: serverTimestamp(),
      })
    })
    return input.revision + 1
  }
  const selectInquiry = (id: string | null) => {
    stopMessages()
    messages.value = []
    selectedInquiryId.value = id
    if (!role.value || !id) return
    const selectedGeneration = generation
    stopMessages = onSnapshot(
      query(
        collection(db, 'messages'),
        where('inquiryId', '==', id),
        limit(100),
      ),
      (view) => {
        if (
          selectedGeneration !== generation ||
          selectedInquiryId.value !== id ||
          !role.value
        )
          return
        messages.value = view.docs
          .map((entry) => {
            const data = entry.data()
            const aiResult = classificationSchema.safeParse(data.aiResult)
            return {
              id: entry.id,
              direction:
                typeof data.direction === 'string' ? data.direction : 'INBOUND',
              subject: typeof data.subject === 'string' ? data.subject : '',
              textBody: typeof data.textBody === 'string' ? data.textBody : '',
              internalDate: toDate(data.internalDate),
              aiResult: aiResult.success ? aiResult.data : null,
              reviewReason:
                typeof data.reviewReason === 'string'
                  ? data.reviewReason
                  : null,
            }
          })
          .sort(
            (left, right) =>
              (left.internalDate?.getTime() ?? 0) -
              (right.internalDate?.getTime() ?? 0),
          )
      },
      () => {
        if (
          selectedGeneration !== generation ||
          selectedInquiryId.value !== id ||
          !role.value
        )
          return
        messages.value = []
        error.value = 'メールのやり取りを取得できませんでした。'
      },
    )
  }
  return {
    state,
    role,
    loggedIn,
    busy,
    error,
    status,
    inquiries,
    selectedInquiryId,
    messages,
    enabled,
    login,
    logout,
    resume,
    selectInquiry,
    loadDraft,
    saveDraft,
    loadAutoReplyTemplate,
    saveAutoReplyTemplate,
  }
}
