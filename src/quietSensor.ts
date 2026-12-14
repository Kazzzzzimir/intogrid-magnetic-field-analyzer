import * as Speech from 'expo-speech';
import { setAudioModeAsync, setIsAudioActiveAsync } from 'expo-audio';
import { Platform } from 'react-native';

/**
 * Tihi način magnetometra na iPhonu.
 *
 * iPhonov magnetometer ima malo šuma (~0,05 µT na os, interval ~9,9 ms) le, ko telefon govori.
 * Približno 5 s po koncu govora preide v šumni način (~2× več šuma, interval ~9,8 ms, ob preklopu
 * luknja ~35 ms). Med merjenjem zato telefon v zanki govori z glasnostjo 1 % (komaj slišno).
 * Glasnost 0 % in tih zvok iz zvočne datoteke ne zadoščata (preizkušeno na iPhonu pri aplikaciji
 * Zemeljski stik).
 */
const VOLUME = 0.01;
const FILL = 'silence '.repeat(80);

let want = false;
let speaking = false;
let gen = 0;
let chain: Promise<void> = Promise.resolve();
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function loop(my: number) {
  if (!want || my !== gen || speaking) return;
  speaking = true;
  try {
    Speech.speak(FILL, {
      language: 'en-US',
      rate: 0.5,
      volume: VOLUME,
      onDone: () => { speaking = false; setTimeout(() => loop(my), 50); },
      onStopped: () => { speaking = false; },
      onError: () => { speaking = false; setTimeout(() => loop(my), 1000); },
    });
  } catch {
    speaking = false;
  }
}

/** vklopi/izklopi tihi govor v zanki (le iPhone; drugje ne naredi nič) */
export function setQuietSensor(on: boolean) {
  if (Platform.OS !== 'ios' || on === want) return;
  want = on;
  const my = ++gen;
  chain = chain
    .then(async () => {
      if (on) {
        try {
          await setAudioModeAsync({ playsInSilentMode: true });
          await setIsAudioActiveAsync(true);
        } catch {
          // zvočne seje ni mogoče nastaviti – vseeno poskusi govoriti
        }
        loop(my);
      } else {
        try { await Speech.stop(); } catch { /* ni govora */ }
        speaking = false;
        await wait(120);
        if (!want) {
          try { await setIsAudioActiveAsync(false); } catch { /* ni seje */ }
        }
      }
    })
    .catch(() => {});
}

/** interval vzorčenja (s), pod katerim je senzor v šumnem načinu (tihi ~9,9 ms, šumni ~9,8 ms) */
export const NOISY_DT = 0.00985;
