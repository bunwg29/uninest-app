import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import { QUERY_CLIENT } from '@core';
import { authService } from './authService';

export interface LandlordVerificationDraft {
  submissionId: string;
  fullName: string;
  identityNumber: string;
  imageUri: string | null;
  phase: 'draft' | 'queued';
  uploadedKey: string | null;
}

const storageKey = (userId: string) => `landlord-verification:${userId}`;
const inFlight = new Map<string, Promise<boolean>>();
const editLocks = new Map<string, Promise<LandlordVerificationDraft | null>>();

export const createLandlordVerificationDraft = (fullName: string): LandlordVerificationDraft => ({
  submissionId: Crypto.randomUUID(),
  fullName,
  identityNumber: '',
  imageUri: null,
  phase: 'draft',
  uploadedKey: null,
});

export const loadLandlordVerificationDraft = async (userId: string) => {
  const saved = await AsyncStorage.getItem(storageKey(userId));

  return saved ? (JSON.parse(saved) as LandlordVerificationDraft) : null;
};

export const saveLandlordVerificationDraft = async (
  userId: string,
  draft: LandlordVerificationDraft
) => AsyncStorage.setItem(storageKey(userId), JSON.stringify(draft));

export const keepLandlordVerificationImage = async (userId: string, uri: string) => {
  const directory = `${FileSystem.documentDirectory}landlord-verification/`;

  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  const destination = `${directory}${userId}-${Crypto.randomUUID()}.jpg`;

  await FileSystem.copyAsync({ from: uri, to: destination });

  return destination;
};

export const clearLandlordVerificationDraft = async (userId: string) => {
  const draft = await loadLandlordVerificationDraft(userId);

  await AsyncStorage.removeItem(storageKey(userId));

  if (draft?.imageUri) {
    await FileSystem.deleteAsync(draft.imageUri, { idempotent: true }).catch(() => undefined);
  }
};

const sendQueuedDraft = async (userId: string) => {
  const draft = await loadLandlordVerificationDraft(userId);

  if (!draft || draft.phase !== 'queued' || !draft.imageUri) return false;

  try {
    let key = draft.uploadedKey;

    if (!key) {
      const info = await FileSystem.getInfoAsync(draft.imageUri);

      if (!info.exists || !info.size) return false;

      const presign = await authService.presignLandlordVerification(
        'identity.jpg',
        'image/jpeg',
        info.size
      );
      const upload = await FileSystem.uploadAsync(presign.uploadUrl, draft.imageUri, {
        httpMethod: 'PUT',
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        headers: { 'Content-Type': 'image/jpeg' },
      });

      if (upload.status < 200 || upload.status >= 300) return false;

      key = presign.key;
      await saveLandlordVerificationDraft(userId, { ...draft, uploadedKey: key });
    }

    await authService.submitLandlordVerification({
      submissionId: draft.submissionId,
      fullName: draft.fullName.trim(),
      identityNumber: draft.identityNumber.trim(),
      documentImageKey: key,
    });
    await clearLandlordVerificationDraft(userId);
    await QUERY_CLIENT.invalidateQueries({ queryKey: ['profile'] });

    return true;
  } catch {
    return false;
  }
};

export const syncLandlordVerificationDraft = (userId: string) => {
  if (editLocks.has(userId)) return Promise.resolve(false);

  const existing = inFlight.get(userId);

  if (existing) return existing;

  const pending = sendQueuedDraft(userId).finally(() => inFlight.delete(userId));

  inFlight.set(userId, pending);

  return pending;
};

export const editQueuedLandlordVerificationDraft = (userId: string) => {
  const existing = editLocks.get(userId);

  if (existing) return existing;

  const pendingSync = inFlight.get(userId);
  const pending = (async () => {
    if (pendingSync) await pendingSync;

    const current = await loadLandlordVerificationDraft(userId);

    if (!current || current.phase !== 'queued') return null;

    const updated: LandlordVerificationDraft = {
      ...current,
      phase: 'draft',
      submissionId: Crypto.randomUUID(),
      uploadedKey: null,
    };

    await saveLandlordVerificationDraft(userId, updated);

    return updated;
  })().finally(() => editLocks.delete(userId));

  editLocks.set(userId, pending);

  return pending;
};
