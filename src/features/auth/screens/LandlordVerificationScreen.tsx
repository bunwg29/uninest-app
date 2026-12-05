import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';
import NetInfo from '@react-native-community/netinfo';
import { useQuery } from '@tanstack/react-query';
import { useNavigation } from '@react-navigation/native';
import { useToast } from '@hooks';
import { BORDER_RADIUS_TOKENS, SPACING_TOKENS, THEME_COLORS } from '@theme';
import {
  Button,
  HeaderBar,
  Input,
  ScreenContainer,
  Typography,
  KeyboardAwareScrollView,
} from '@ui';
import { authService } from '../services';
import {
  createLandlordVerificationDraft,
  editQueuedLandlordVerificationDraft,
  keepLandlordVerificationImage,
  loadLandlordVerificationDraft,
  saveLandlordVerificationDraft,
  syncLandlordVerificationDraft,
  type LandlordVerificationDraft,
} from '../services/landlordVerificationDraft';
import { useAuth } from '../hooks';

const IDENTITY_PATTERN = /^(\d{9}|\d{12})$/;

const readIdentityNumber = (text: string) => {
  const candidates = text.match(/(?:\d[\s.-]?){12}|(?:\d[\s.-]?){9}/g) ?? [];

  return (
    candidates
      .map((value) => value.replace(/\D/g, ''))
      .find((value) => IDENTITY_PATTERN.test(value)) ?? ''
  );
};

interface LandlordVerificationScreenProps {
  onVerified?: () => void;
}

export const LandlordVerificationScreen = ({ onVerified }: LandlordVerificationScreenProps) => {
  const navigation = useNavigation();
  const toast = useToast();
  const { user } = useAuth();
  const userId = user?.id;
  const [draft, setDraft] = useState<LandlordVerificationDraft>(() =>
    createLandlordVerificationDraft(user?.fullName ?? '')
  );
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string>();
  const profileQuery = useQuery({
    queryKey: ['profile'],
    queryFn: authService.getProfile,
    enabled: Boolean(userId),
    refetchOnMount: 'always',
  });
  const serverStatus = profileQuery.data?.verificationStatus;

  useEffect(() => {
    if (!userId) return;

    let active = true;

    void loadLandlordVerificationDraft(userId)
      .catch(() => null)
      .then((saved) => {
        if (!active) return;

        setDraft(saved ?? createLandlordVerificationDraft(user?.fullName ?? ''));
        setLoaded(true);
      });

    return () => {
      active = false;
    };
  }, [userId, user?.fullName]);

  useEffect(() => {
    if (!userId || !loaded || draft.phase !== 'draft') return;

    const timeout = setTimeout(() => {
      void saveLandlordVerificationDraft(userId, draft).catch(() =>
        toast.error('Không thể lưu hồ sơ trên thiết bị')
      );
    }, 250);

    return () => clearTimeout(timeout);
  }, [draft, loaded, toast, userId]);

  useEffect(() => {
    if (!userId || !loaded || draft.phase !== 'queued') return;

    const unsubscribe = NetInfo.addEventListener((state) => {
      if (state.isConnected)
        void syncLandlordVerificationDraft(userId).then((sent) => {
          if (sent) setDraft(createLandlordVerificationDraft(user?.fullName ?? ''));
        });
    });

    return unsubscribe;
  }, [draft.phase, loaded, userId, user?.fullName]);

  const handleImage = async (source: 'camera' | 'library') => {
    if (!userId) return;

    const permission =
      source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();

    if (!permission.granted) {
      toast.error('Vui lòng cấp quyền truy cập ảnh hoặc máy ảnh');

      return;
    }

    const result =
      source === 'camera'
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.9 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.9 });

    if (result.canceled || !result.assets[0]) return;

    const asset = result.assets[0];

    setBusy(true);

    try {
      const manipulated = await ImageManipulator.manipulate(asset.uri).renderAsync();
      const jpeg = await manipulated.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
      const imageUri = await keepLandlordVerificationImage(userId, jpeg.uri);
      const info = await FileSystem.getInfoAsync(imageUri);

      if (!info.exists || !info.size || info.size > 100 * 1024 * 1024) {
        await FileSystem.deleteAsync(imageUri, { idempotent: true });
        throw new Error('Ảnh giấy tờ không hợp lệ');
      }

      const updated = { ...draft, imageUri, uploadedKey: null };

      await saveLandlordVerificationDraft(userId, updated);

      if (draft.imageUri) {
        await FileSystem.deleteAsync(draft.imageUri, { idempotent: true }).catch(() => undefined);
      }

      setDraft(updated);

      try {
        const { default: MlkitOcr } = await import('rn-mlkit-ocr');
        const result = await MlkitOcr.recognizeText(imageUri, 'latin');
        const number = readIdentityNumber(result.text);

        if (number) {
          setDraft((current) => ({ ...current, identityNumber: number }));
          toast.info('Đã nhận diện số giấy tờ. Vui lòng kiểm tra lại.');
        } else {
          toast.info('Không đọc được số giấy tờ. Bạn có thể nhập thủ công.');
        }
      } catch {
        toast.info('OCR chưa khả dụng trên bản này. Bạn có thể nhập thủ công.');
      }
    } catch {
      toast.error('Không thể lưu ảnh giấy tờ trên thiết bị');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async () => {
    if (!userId) return;

    if (draft.fullName.trim().length < 2) {
      setErrorMessage('Vui lòng nhập họ và tên');

      return;
    }

    if (!IDENTITY_PATTERN.test(draft.identityNumber.trim())) {
      setErrorMessage('Số CCCD/CMND phải gồm 9 hoặc 12 chữ số');

      return;
    }

    if (!draft.imageUri) {
      toast.error('Vui lòng thêm ảnh giấy tờ');

      return;
    }

    setErrorMessage(undefined);
    const queued: LandlordVerificationDraft = { ...draft, phase: 'queued' };

    setBusy(true);

    try {
      await saveLandlordVerificationDraft(userId, queued);
      setDraft(queued);
      const sent = await syncLandlordVerificationDraft(userId);

      if (sent) {
        setDraft(createLandlordVerificationDraft(user.fullName));
        toast.success('Đã nộp hồ sơ. Vui lòng chờ quản trị viên duyệt.');
        onVerified?.();
      } else {
        toast.info('Đã lưu hồ sơ trên thiết bị. App sẽ gửi khi có kết nối.');
      }
    } catch {
      toast.error('Không thể lưu hồ sơ trên thiết bị');
    } finally {
      setBusy(false);
    }
  };

  const handleEditQueued = async () => {
    if (!userId) return;

    setBusy(true);

    try {
      const updated = await editQueuedLandlordVerificationDraft(userId);

      if (updated) setDraft(updated);
      else {
        await profileQuery.refetch();
        setDraft(createLandlordVerificationDraft(user?.fullName ?? ''));
      }
    } catch {
      toast.error('Không thể chỉnh sửa hồ sơ trên thiết bị');
    } finally {
      setBusy(false);
    }
  };

  if (!loaded) {
    return (
      <ScreenContainer>
        <ActivityIndicator color={THEME_COLORS.PRIMARY} />
      </ScreenContainer>
    );
  }

  const status =
    serverStatus === 'verified'
      ? 'Tài khoản đã được xác minh. Bạn có thể đăng tin.'
      : serverStatus === 'pending_review'
        ? 'Hồ sơ đã được gửi. Vui lòng chờ quản trị viên duyệt.'
        : serverStatus === 'rejected'
          ? `Hồ sơ bị từ chối: ${profileQuery.data?.verificationReviewReason ?? 'Vui lòng gửi lại hồ sơ.'}`
          : 'Hoàn thiện hồ sơ để được phép đăng tin.';

  return (
    <ScreenContainer keyboardAvoiding>
      <HeaderBar title="Xác minh Chủ trọ" onBack={() => navigation.goBack()} />
      <KeyboardAwareScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.notice}>
          <Typography variant="body1" weight="BOLD">
            {status}
          </Typography>
          <Typography variant="body2" colorKey="TEXT_SECONDARY">
            OCR chỉ hỗ trợ nhập liệu. Hãy kiểm tra thông tin trước khi gửi.
          </Typography>
        </View>

        {serverStatus !== 'verified' && serverStatus !== 'pending_review' ? (
          draft.phase === 'queued' ? (
            <View style={styles.section}>
              <Typography variant="body1">Đã lưu trên thiết bị, chờ gửi khi có kết nối.</Typography>
              <Button
                title="Gửi lại"
                fullWidth
                isLoading={busy}
                onPress={() => {
                  if (!userId) return;

                  setBusy(true);
                  void syncLandlordVerificationDraft(userId)
                    .then((sent) => {
                      if (sent) {
                        setDraft(createLandlordVerificationDraft(user.fullName));
                        toast.success('Đã nộp hồ sơ. Vui lòng chờ duyệt.');
                        onVerified?.();
                      } else toast.error('Chưa thể gửi. Hồ sơ vẫn được lưu trên thiết bị.');
                    })
                    .finally(() => setBusy(false));
                }}
              />
              <Button
                title="Chỉnh sửa hồ sơ"
                variant="outline"
                fullWidth
                disabled={busy}
                onPress={() => void handleEditQueued()}
              />
            </View>
          ) : (
            <View style={styles.section}>
              <Input
                label="Họ và tên trên giấy tờ"
                value={draft.fullName}
                onChangeText={(fullName) => setDraft((current) => ({ ...current, fullName }))}
                errorMessage={
                  errorMessage && draft.fullName.trim().length < 2 ? errorMessage : undefined
                }
              />
              <Input
                label="Số CCCD/CMND"
                value={draft.identityNumber}
                onChangeText={(identityNumber) =>
                  setDraft((current) => ({
                    ...current,
                    identityNumber: identityNumber.replace(/[^0-9]/g, ''),
                  }))
                }
                keyboardType="number-pad"
                maxLength={12}
                placeholder="Nhập 9 hoặc 12 chữ số"
                errorMessage={
                  errorMessage && draft.fullName.trim().length >= 2 ? errorMessage : undefined
                }
              />
              <View style={styles.imageFrame}>
                {draft.imageUri ? (
                  <Image
                    source={{ uri: draft.imageUri }}
                    style={styles.image}
                    resizeMode="contain"
                  />
                ) : (
                  <Typography variant="body2" colorKey="TEXT_SECONDARY">
                    Chưa có ảnh giấy tờ
                  </Typography>
                )}
              </View>
              <Button
                title="Chụp ảnh giấy tờ"
                variant="outline"
                fullWidth
                disabled={busy}
                onPress={() => void handleImage('camera')}
              />
              <Button
                title="Chọn ảnh từ máy"
                variant="outline"
                fullWidth
                disabled={busy}
                onPress={() => void handleImage('library')}
              />
              <Button
                title="Gửi hồ sơ xác minh"
                fullWidth
                isLoading={busy}
                onPress={() => void handleSubmit()}
              />
            </View>
          )
        ) : null}
      </KeyboardAwareScrollView>
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  content: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    padding: SPACING_TOKENS.MD,
    gap: SPACING_TOKENS.MD,
  },
  notice: {
    padding: SPACING_TOKENS.MD,
    borderRadius: BORDER_RADIUS_TOKENS.MD,
    backgroundColor: THEME_COLORS.WARNING_LIGHT,
    gap: SPACING_TOKENS.SM,
  },
  section: { gap: SPACING_TOKENS.MD },
  imageFrame: {
    minHeight: 180,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: BORDER_RADIUS_TOKENS.MD,
    backgroundColor: THEME_COLORS.SURFACE_MUTED,
  },
  image: { width: '100%', height: 220 },
});
