/* WhatsApp click-to-chat for every plan: opens WhatsApp on this computer or phone with the message typed in. */
export { waLink, billText } from '../../shared/wa.ts';
import { waLink } from '../../shared/wa.ts';

/** Opens the chat in a new tab (WhatsApp Desktop or Web takes over from there). */
export function openWa(phone: string, text = '') {
  window.open(waLink(phone, text), '_blank', 'noopener');
}
