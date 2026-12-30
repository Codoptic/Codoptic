// The two packages ship no types. Only what lib/remote uses is described.
declare module 'web-push' {
  export interface PushSubscription { endpoint: string; keys: { p256dh: string; auth: string } }
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: PushSubscription,
    payload: string,
    options: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high'; topic?: string; timeout?: number },
  ): Promise<{ statusCode: number }>;
}
declare module 'qrcode' {
  export function toString(text: string, options: { type: 'svg'; margin?: number; errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' }): Promise<string>;
  export function toDataURL(text: string, options?: { margin?: number; width?: number }): Promise<string>;
}
