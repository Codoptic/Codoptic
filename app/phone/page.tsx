import { PhoneApp } from '@/components/phone/PhoneApp';

// Opened through the phone gateway (lib/remote/gateway.ts), which checks who is asking.
export default function PhonePage() {
  return <PhoneApp />;
}
