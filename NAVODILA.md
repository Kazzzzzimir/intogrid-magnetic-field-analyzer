# Magnetni tok – navodila

Aplikacija iz magnetometra v iPhonu izračuna obliko toka, THD, harmonike (do 40.),
frekvenco omrežja, RMS, temenski faktor, faktor oblike in K-faktor. Meri lahko
posamezne faze (L1, L2, L3) in jih primerja.

## Zagon na iPhonu (brez Maca)

1. Na iPhone iz App Stora namesti brezplačno aplikacijo **Expo Go**.
2. Na računalniku odpri PowerShell in zaženi:

   ```powershell
   cd C:\dev\magnetni-tok
   npx expo start
   ```

3. Prikaže se QR koda. Skeniraj jo s **kamero** iPhona in tapni obvestilo, da se odpre v Expo Go.
   - Računalnik in telefon morata biti na **istem Wi-Fi omrežju**.
   - Če Windows vpraša za dovoljenje požarnega zidu za Node.js, ga dovoli (zasebna omrežja).
   - Če se aplikacija ne poveže, poskusi z: `npx expo start --tunnel`
4. Aplikacija ostane odprta v Expo Go, dokler na računalniku teče `npx expo start`.
   Ustaviš ga s `Ctrl+C`.

## Merjenje

1. Telefon položi ob **en vodnik** (ne okoli celega kabla) in ga med meritvijo ne premikaj.
2. Izberi fazo (L1/L2/L3 ali — za prosto meritev), trajanje in tapni **Začni meritev**.
3. Če aplikacija opozori na premajhno pokritost faze, izberi daljše trajanje.
4. **Os**: »Samodejno« izbere smer najmočnejšega signala. Če telefon zaznava več virov,
   preizkusi posamezne osi X, Y, Z.
5. **Deli CSV** pošlje surove podatke (čas, x, y, z), npr. po e-pošti.

## Kako deluje

Senzor meri le ~50–100-krat na sekundo, tok pa je periodičen (50 Hz). Aplikacija zelo
natančno določi omrežno frekvenco (in sledi njenim počasnim spremembam), vsak vzorec
postavi na pravo mesto v periodi in harmonike izračuna z metodo najmanjših kvadratov
neposredno iz vzorcev (ekvivalentno vzorčenje).

## Za razvijalce

- Izračun: `src/analysis.ts`, simulirani podatki: `src/demo.ts`
- Preizkus izračuna: `node scripts/test-analysis.ts`
- Preverjanje tipov: `npx tsc --noEmit`
