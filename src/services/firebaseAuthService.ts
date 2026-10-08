import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  type ConfirmationResult
} from 'firebase/auth';
import { logSafeError } from '../utils/logger';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID
};

const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
export const firebaseAuth = getAuth(app);

firebaseAuth.languageCode = 'en';

declare global {
  interface Window {
    recaptchaVerifier?: RecaptchaVerifier;
    confirmationResult?: ConfirmationResult;
  }
}

export function clearOtpState(): void {
  window.confirmationResult = undefined;
  if (window.recaptchaVerifier) {
    try {
      window.recaptchaVerifier.clear();
    } catch {
      // ignore
    }
    window.recaptchaVerifier = undefined;
  }
  const oldContainer = document.getElementById('recaptcha-container');
  if (oldContainer) {
    oldContainer.remove();
  }
}

export async function sendOtpToPhoneNumber(phoneNumber: string): Promise<void> {
  let formattedNumber = phoneNumber.trim();
  if (!formattedNumber.startsWith('+')) {
    if (formattedNumber.length === 10) {
      formattedNumber = `+91${formattedNumber}`;
    } else {
      formattedNumber = `+${formattedNumber}`;
    }
  }

  // 1. Completely clear and remove any previous verifier and DOM node
  clearOtpState();

  // 2. Create a brand new DOM container for grecaptcha
  const freshContainer = document.createElement('div');
  freshContainer.id = 'recaptcha-container';
  document.body.appendChild(freshContainer);

  try {
    // 3. Initialize fresh RecaptchaVerifier with the new DOM element
    const verifier = new RecaptchaVerifier(firebaseAuth, freshContainer, {
      size: 'invisible',
      callback: () => {
        // reCAPTCHA solved
      },
      'expired-callback': () => {
        clearOtpState();
      }
    });

    window.recaptchaVerifier = verifier;

    const confirmationResult = await signInWithPhoneNumber(firebaseAuth, formattedNumber, verifier);
    window.confirmationResult = confirmationResult;
  } catch (err: any) {
    logSafeError('Firebase sendOtp', err);
    clearOtpState();

    if (err.code === 'auth/unauthorized-domain') {
      throw new Error(
        `Domain '${window.location.hostname}' is not authorized. Please add it in Firebase Console > Authentication > Settings > Authorized Domains.`
      );
    } else if (err.code === 'auth/invalid-phone-number') {
      throw new Error('Invalid mobile number. Please check the 10-digit number.');
    } else if (err.code === 'auth/too-many-requests' || err.code === 'auth/quota-exceeded') {
      throw new Error('Too many OTP attempts or SMS limit reached. Please wait a few minutes.');
    } else if (err.code === 'auth/captcha-check-failed') {
      throw new Error('reCAPTCHA verification failed. Please try again.');
    }
    throw new Error(err.message || 'Failed to send OTP. Please try again.');
  }
}

export async function verifyOtpCode(otpCode: string): Promise<boolean> {
  if (!window.confirmationResult) {
    throw new Error('No active OTP request found. Please request a new OTP.');
  }

  try {
    const result = await window.confirmationResult.confirm(otpCode.trim());
    return !!result.user;
  } catch (err: any) {
    logSafeError('Firebase verifyOtp', err);
    if (err.code === 'auth/invalid-verification-code') {
      throw new Error('Invalid 6-digit OTP code. Please check and re-enter.');
    } else if (err.code === 'auth/code-expired') {
      throw new Error('OTP code has expired. Please request a new code.');
    }
    throw new Error(err.message || 'OTP verification failed.');
  }
}
