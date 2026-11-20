---
course: E-Commerce
module: M09
title: Security and Online Payment
time: 5 h
sources: ["[S8a]", "[S8b]", "[LT ch.5 p.272-340]", "[RQ p.3]", "[OL wk 12]", "[ESEA p.36]"]
tags: [ecommerce, module]
---

# M09 · Security and Online Payment

← [[M08 - E-Government and Digital Government]] · [[00 - Course Map]] · Next → [[M10 - Order Fulfilment and E-Logistics]]

> [!abstract] Module overview
> Trust is the threshold concept behind every online purchase, and security plus payment systems are how it's earned. This module covers the security environment and its six dimensions, the threats, the cryptography that protects transactions (with a runnable Python demo), network and management defences including the five-step security plan, payment systems from credit cards to e-wallets and QR codes in Vietnam, and the legal side (e-transactions, e-signatures, e-contracts).
> **Lessons:** 9.1 The security environment · 9.2 Threats and vulnerable points · 9.3 Cryptography: how encryption, signatures and certificates work · 9.4 Securing channels, networks and organisations · 9.5 Online payment systems · 9.6 E-contracts and the legal framework
> **Textbook reading:** Laudon & Traver 17e ch.5 (pp. 272–340)

> [!warning] ⚠ Source problems in this chapter's slides
> 1. `[S8b s.19]` says the cipher text is encrypted "with recipient's private key – creating digital signature". **Wrong**: a signature uses the **sender's** private key. The slide's own figure `[S8b s.20]` (step 4, "Sender's private key") and Laudon get it right. Corrected in Lesson 9.3.
> 2. The security deck is titled "Chapter 9: E commerce security and Payment system" `[S8b s.1]` but is course Ch.8.
> 3. Figure references ("Figure 4.15, Page 290" etc.) point to an older Laudon edition, where security was ch.4. In the 17e it's ch.5.
> 4. Payment shares ("46% of online payments in 2014") `[S8a s.3]` and the trust-seal survey (2013) `[S8a s.10]` are dated.

---

## Lesson 9.2 · Threats and vulnerable points

### 1. Learning objectives
- **Name** the three major points of vulnerability in a typical online transaction.
- **Define** the main security threats.
- **Describe** steps a company can take to curtail cybercriminal activity.

### 2. Why this matters
`[RQ p.3]`: "Name the major points of vulnerability in a typical online transaction", "Explain some of the ways cybercriminals deceive consumers and merchants", "What are some of the steps a company can take to curtail cybercriminal activity within the business?"

### 3. Core explanation
**A typical transaction** `[S8b s.6]`: online consumer ↔ ISP ↔ merchant website (online store and database server) ↔ customer's card bank and merchant bank, plus the warehouse and shipping.

**Three key points of vulnerability** `[S8b s.5, s.7]`:
1. **Client**: Wi-Fi listening, wiretaps, web beacons.
2. **Server**: customer-list hacks, SQL injection on the database server, DoS on the bank.
3. **Communications pipeline**: interception in transit; security breaches between banks.

**Threats** `[S8b s.8–12]` `[LT §5.2]`:
- **Malicious code (malware)** at client and server:
  - **exploits/exploit kits** (code taking advantage of software vulnerabilities);
  - **drive-by downloads** (malware downloaded just by visiting a page);
  - **viruses** (replicate by attaching to files);
  - **worms** (spread on their own between computers);
  - **ransomware** (encrypts data and demands payment, e.g. WannaCry, Cryptolocker);
  - **Trojan horses** (appear benign but do harm, e.g. Zeus, Emotet);
  - **backdoors**;
  - **bots/botnets** (networks of infected machines under remote control) `[LT Table 5.3]`.
- **Potentially unwanted programs (PUPs)**: browser parasites, adware, spyware.
- **Phishing**: deceptive online attempts to obtain confidential information through **social engineering**, e-mail scams and **spear phishing** (targeted). Leads to **identity fraud/theft**.
- **Hacking**: hackers vs crackers; white, black and grey hats; **hacktivism**; **cybervandalism** (disrupting, defacing, destroying sites).
- **Data breaches** and **credit-card fraud/theft**.
- **Spoofing** (hiding identity with a forged e-mail or IP address), **pharming** (redirecting to a fake site), **spam (junk) websites** and **link farms**.
- **Sniffing** (eavesdropping on network traffic) and **man-in-the-middle** attacks.
- **DoS/DDoS** (flooding a site with useless traffic from one or many machines).
- **Insider attacks**; **poorly designed software** (e.g. the Log4Shell vulnerability `[LT p.296]`).
- Platform issues: **social network**, **mobile** (**vishing** = voice phishing, **smishing** = SMS phishing, **madware**), **cloud**, **IoT**, **metaverse**.

**How cybercriminals deceive consumers and merchants** (the `[RQ]` answer): phishing and spear phishing, spoofed e-mail and sites, pharming, fake shopping sites, fraudulent orders with stolen cards (card-not-present fraud), account takeover, social-engineering calls (posing as banks or couriers), and malicious ads and apps `[LT §5.2]`.

**Steps to curtail cybercrime in a business** (the `[RQ]` answer), combining `[LT §5.3–5.4]`:
1. Do a **risk assessment** and write a **security policy** (Lesson 9.4).
2. **Encrypt** data in transit (TLS) and at rest.
3. Use **firewalls, proxies, IDS/IPS**; segment networks.
4. **Patch** operating systems and software promptly; run anti-virus.
5. Use strong **authentication**: multi-factor, biometrics; least-privilege **access controls**.
6. **Train employees** against phishing and social engineering, and screen and monitor insiders.
7. Use **fraud detection** on payments (3-D Secure, tokenisation) [Added context].
8. Run **security audits** and penetration tests; have an **incident-response** plan.
9. Work with **law enforcement** and report incidents.

### 4. Worked examples
**Example 1 (source figure): map the vulnerable points** `[S8b s.7]`. Client: Wi-Fi listening, wiretap, web beacons. Server: customer list hack, SQL injection. Pipeline: security breach between merchant and banks; DoS, card theft and hacking at the card bank.

**Example 2 [Added context]: a Vietnamese delivery scam.** After ordering on Shopee, a buyer gets a call from a fake "courier" asking them to pay a "shipping fee difference" via a link. The link leads to a fake banking page (**phishing + pharming**), with data leaked from somewhere in the chain (**privacy/confidentiality breach**). Defences: platforms mask buyer phone numbers; consumer education; banks' fraud warnings.

### 5. Visual aid
```mermaid
flowchart TB
  C[Client: Wi-Fi listening · malware · web beacons] -- pipeline: sniffing · MITM --> S[Merchant servers: SQL injection · customer list hack · DoS]
  S -- pipeline --> B[Banks: card theft · breach]
```
*`[S8b s.7]`.*

### 6. Common misconceptions and pitfalls
- **Virus vs worm.** A virus needs a host file and user action; a worm spreads by itself.
- **"Only outsiders attack."** Insider attacks are among the most damaging `[LT p.294]`.
- **Phishing vs pharming.** Phishing lures you with a message; pharming silently redirects you to a fake site.

### 7. Check your understanding
4. Name the three points of vulnerability.
5. Distinguish spear phishing, vishing and smishing.
6. List five steps a company can take to curtail cybercrime.

### 8. Key takeaways
- Vulnerable points: client, server, pipeline.
- Threats: malware, PUPs, phishing, hacking, breaches, card fraud, spoofing/pharming, sniffing/MITM, DoS/DDoS, insiders, bad software, social/mobile/cloud/IoT/metaverse issues.
- Defence combines technology, policies, training and law.

### 9. Source references
`[S8b s.5–12]` · `[LT §5.2 p.281–301]` · `[RQ p.3 Ch.8 Q2, Q4–5]`

---

## Lesson 9.5 · Online payment systems

### 1. Learning objectives
- **Describe** the steps and parties in an online credit-card transaction.
- **Explain** the limitations of credit cards, including why they discriminate against some consumers.
- **Describe** alternative systems (stored value, mobile/NFC, QR, digital cash, cryptocurrencies, EBPP) and **B2B payment instruments**.
- **Describe** Vietnam's online payment landscape.

### 2. Why this matters
`[RQ p.3]`: "Briefly discuss the disadvantages of credit cards as the standard for online payments. How does requiring a credit card for payment discriminate against some consumers?" and "Describe the major steps involved in an online credit card transaction". `[OL wk 12]`: 8.1–8.4 incl. payment in Vietnam.

### 3. Core explanation
**Online credit-card transaction** `[S8a s.4]` `[LT p.323–324]`. Online card payments are **card-not-present (CNP)** transactions, like mail-order/telephone-order (MOTO): no card seen, no imprint, no signature, which is the main reason charges can be disputed later.

*Five parties*: consumer, merchant, **clearinghouse**, merchant bank (the "acquiring bank") and the consumer's **card-issuing bank**. The merchant needs a **merchant account** (a bank account that can process card payments).

*Six steps*:
1. The consumer makes a purchase (adds to cart, goes to checkout).
2. **TLS** provides a secure connection through the Internet to the merchant server.
3. The merchant software contacts the **clearinghouse** (a financial intermediary that authenticates cards and verifies balances).
4. The clearinghouse verifies the account and balance with the **issuing bank**.
5. The issuing bank credits the **merchant account** (via the merchant bank).
6. A monthly statement is issued with the debit for the purchase.

**Limitations of credit cards** `[S8a s.3]` `[LT p.324–325]`:
- **Security**: neither merchant nor consumer can be fully authenticated. The merchant could be a criminal collecting card numbers; the consumer could be a thief.
- **Merchant risk**: consumers can repudiate charges after goods ship (chargebacks). EMV chips cut card-present fraud, so criminals moved to CNP fraud.
- **Cost**: administrative and transaction fees (merchant discount rates).
- **Social equity**: many people don't have credit cards. Young people, low-income, unbanked and rural people, people without credit history and many in developing countries are **excluded**. This is how requiring a credit card *discriminates* against them [Added context: and it's why COD, e-wallets and bank-transfer QR dominate in Vietnam].

**Alternative online payment systems** `[S8a s.5–9]` `[LT p.325–332]`:
- **Online stored-value systems** (PayPal): payments from a balance or a linked bank or card account; the merchant never sees card details. Others: Amazon Pay, Google Pay, Stripe; "buy now, pay later" (Bill Me Later; in VN, Fundiin, Kredivo [Added context]).
- **Mobile payment systems**: phones as payment devices. **NFC** (near-field communication, short-range wireless for sharing data between devices): Apple Pay, Google Wallet. **QR code payments**: an app generates or scans a 2D code and deducts payment from the wallet `[LT p.327]`. **Mobile wallets** store cards, coupons and vouchers.
- **Digital cash** (algorithm-generated tokens usable in the real world, e.g. Bitcoin) vs **virtual currencies** (circulating within a virtual world: Linden Dollars, game coins) `[S8a s.7]`.
- **Blockchain and cryptocurrencies** `[LT p.328]`: blockchain lets organisations create and verify transactions on a network "nearly instantaneously without a central authority", as a linked chain of blocks.
- **EBPP (electronic billing presentment and payment)** `[S8a s.8–9]`: online systems for monthly bills, more than 50% of bill payments. Two models: **biller-direct** (dominant: telephone, utilities, card companies present bills on their own sites) and **consolidator** (one site aggregates many bills: banks, Paytrust, CheckFree), supported by **infrastructure providers** (Fiserv, Yodlee, FIS, ACI, MasterCard RPPS).

**B2B payment instruments** `[S8a s.2]` [Added context: definitions; details in M12]:
- **Collection** (documentary collection, D/P or D/A): banks exchange shipping documents against payment or acceptance.
- **Letter of credit (L/C)**: the buyer's bank guarantees payment once compliant documents are presented.
- **Remittance** (telegraphic transfer, T/T): a direct bank transfer.
- **Letter of guarantee**: a bank promises to pay if its client fails to perform.

**Vietnam's payment landscape** `[S8a s.3]` `[ESEA p.36]`:
- domestic and international **cards** (Visa, Mastercard, JCB, Napas);
- **QR codes** (VietQR/Napas 247 bank transfers [Added context]);
- **mobile money** (Viettel Money, VNPT Money, MobiFone);
- **e-wallets** (MoMo, ZaloPay, ShopeePay, VNPay, Moca, Payoo, VTC Pay);
- **payment gateways** (VNPay, Ngân Lượng, Bảo Kim);
- still significant **COD** [Added context].

e-Conomy SEA 2024: QR adoption has "significantly boosted e-wallet and account-to-account (A2A) transactions, particularly in Indonesia and Vietnam". Cards carry higher merchant discount rates (MDRs) than e-wallets `[ESEA p.36]`.

**Tools for building trust in e-payment** `[S8a s.10]`: trust seals (2013 survey: Norton 35.6%, McAfee 22.9%, TRUSTe and BBB 13.2% each…).

### 4. Worked examples
**Example 1 (source flow): trace a 500,000 VND Visa purchase on a Vietnamese site.** (1) The buyer checks out. (2) TLS secures the session. (3) The merchant's gateway (e.g. VNPay) sends the card data to the card network (clearinghouse role). (4) The network checks with the issuing bank (e.g. Techcombank), which approves after 3-D Secure OTP [Added context]. (5) Funds settle to the merchant's acquiring bank account, minus the MDR. (6) The amount appears on the buyer's statement.

**Example 2 [Added context]: payment-method economics for a shop with 1,000 orders/month at an average 300,000 VND.**

| Method | Fee | Monthly cost | Other risk |
|---|---|---|---|
| Card (assumed 2.5% MDR) | 2.5% | $1{,}000 \times 300{,}000 \times 0.025 = 7.5$M | Chargebacks |
| E-wallet (assumed 1.5%) | 1.5% | 4.5M | Low |
| VietQR bank transfer (assumed 0%) | 0 | 0 | Manual reconciliation unless automated |
| COD via carrier (assumed 1% COD fee + 15% refusal rate × 30,000 VND return shipping) | | $3.0\text{M} + 150 \times 30{,}000 = 7.5$M | Refusals, cash handling |

*Interpretation:* COD looks "free" but refusals make it as costly as cards. That's why platforms push e-wallets with vouchers. All rates are illustrative.

### 5. Visual aid
```mermaid
sequenceDiagram
  participant C as Consumer
  participant M as Merchant
  participant CH as Clearinghouse
  participant IB as Issuing bank
  participant MB as Merchant bank
  C->>M: 1 Purchase (cart →<br>checkout)
  C-->>M: 2 TLS secure<br>session
  M->>CH: 3 Authorise card
  CH->>IB: 4 Verify account &<br>balance
  IB->>MB: 5 Credit merchant<br>account
  IB-->>C: 6 Monthly<br>statement with<br>debit
```
*`[S8a s.4]` `[LT Fig. 5.10]`.*

### 6. Common misconceptions and pitfalls
- **"Online card payments are as safe as in-store."** CNP is riskier for merchants: no card, no signature, chargebacks.
- **Digital cash vs virtual currency.** Usable in the real world vs inside one virtual world.
- **Biller-direct vs consolidator.** One biller's own site vs one site aggregating many billers.

### 7. Check your understanding
14. Name the five parties in an online card transaction.
15. Give the four limitations of credit cards and explain social equity.
16. Distinguish NFC and QR-code mobile payments.

### 8. Key takeaways
- Card payments are CNP. There are five parties, six steps, and a merchant account and clearinghouse are needed.
- Limitations: security, merchant risk, cost, social equity (excludes those without cards).
- Alternatives: stored value (PayPal), mobile (NFC, QR, wallets), digital cash and crypto/blockchain, EBPP (biller-direct vs consolidator). B2B: collection, L/C, remittance, guarantee.
- Vietnam: QR/e-wallets/A2A rising fast; cards cost more; COD persists.

### 9. Source references
`[S8a s.2–10]` · `[LT §5.5 p.322–332]` · `[ESEA p.36]` · `[RQ p.3 Ch.8 Q9–10]` · `[OL wk 12]`

---

## Module summary
Online theft is remote, anonymous and global, so EC needs security across **six dimensions** (integrity, nonrepudiation, authenticity, confidentiality, privacy, availability), balanced against usability (9.1). Threats hit the **client, server and pipeline**: malware, phishing, hacking, breaches, card fraud, spoofing, sniffing and DoS, from outsiders and insiders alike (9.2). **Cryptography** answers most of them: symmetric and public-key encryption for confidentiality, hashes for integrity, **signatures with the sender's private key** for authenticity and nonrepudiation, digital envelopes for speed, and certificates/PKI for trust. Encryption covers 4 of 6 dimensions (9.3). **TLS, VPNs, firewalls, proxies, IDS** and a five-step **security plan** protect channels, networks and organisations (9.4). **Payments** run on card networks (CNP, five parties, six steps) whose limits, including social equity, pushed alternatives such as stored value, mobile/NFC/QR, crypto, EBPP and, in Vietnam, e-wallets and QR transfers (9.5). The legal layer makes **e-contracts and digital signatures** binding and protects personal data (9.6). M10 follows the order after payment into **fulfilment and logistics**.

## Practice problems
1. *(Recall)* List the six security dimensions with the customer's question for each.
2. *(Recall)* Give the five steps of an e-commerce security plan.
3. *(Application)* Classify each threat and the dimension it violates: (a) ransomware encrypts a shop's orders database; (b) a fake "Lazada" SMS with a login link; (c) an employee copies the customer list to a USB drive; (d) a botnet floods a site during 11.11.
4. *(Application, calculation)* Using `toy_crypto.py`, generate keys with p = 47, q = 59, e = 17. Compute n, φ and d by hand (show d·e mod φ = 1), encrypt m = 99 and decrypt it.
5. *(Application, calculation)* Rank risks by expected loss: A (value 2,000M, p = 0.08), B (800M, 0.30), C (4,000M, 0.02), D (600M, 0.5).
6. *(Analysis)* Compare and contrast firewalls and proxy servers with a scenario where each is the right tool.
7. *(Analysis)* Discuss the disadvantages of credit cards as the standard for online payment and how requiring them discriminates. Relate this to Vietnam's payment mix.
8. *(Evaluation, open-ended)* A Vietnamese D2C cosmetics brand must choose payment options and security measures for its new site. Evaluate cards, e-wallets, VietQR and COD on cost, conversion, fraud risk and customer reach, and propose a security plan (five steps) proportionate to an SME. (350 words)

## Full solutions
> [!success]- Solution 1
> Integrity (was my message altered?), nonrepudiation (can a party deny the action?), authenticity (who am I dealing with?), confidentiality (can others read my messages?), privacy (can I control how my information is used?), availability (can I access the site?) `[S8b s.3]`.

> [!success]- Solution 2
> Perform a risk assessment; develop a security policy; develop an implementation plan; create a security organisation; perform a security audit `[S8b s.33]`.

> [!success]- Solution 3
> (a) Malware (ransomware) → availability (and integrity).
> (b) Phishing/smishing → authenticity (and confidentiality of credentials).
> (c) Insider attack / data breach → confidentiality and privacy.
> (d) DDoS → availability.

> [!success]- Solution 4
> $n = 47 \times 59 = 2773$; $\varphi = 46 \times 58 = 2668$.
> Find $d$ with $17d \equiv 1 \pmod{2668}$: $d = 157$, since $17 \times 157 = 2669 = 2668 + 1$ ✓.
> Encrypt: $c = 99^{17} \bmod 2773 = 2576$ (`pow(99,17,2773)`). Decrypt: $2576^{157} \bmod 2773 = 99$ ✓ (`pow(2576,157,2773)`).

> [!success]- Solution 5
> Expected losses: A $= 2{,}000 \times 0.08 = 160$; B $= 800 \times 0.30 = 240$; C $= 4{,}000 \times 0.02 = 80$; D $= 600 \times 0.5 = 300$.
> Rank: **D (300) > B (240) > A (160) > C (80)**.
> Note: C has the biggest single impact. Some firms also weight catastrophic, low-probability risks more heavily.

> [!success]- Solution 6
> Use the Lesson 9.4 table.
> - Firewall scenario: allow only HTTPS to the web server and block everything else inbound.
> - Proxy scenario: route all staff web traffic through a proxy that blocks malicious sites and hides internal IPs.
> Both build a wall; firewalls filter packets by policy, while proxies mediate requests on clients' behalf `[LT p.312–314]`.

> [!success]- Solution 7
> Disadvantages: weak authentication of both parties; merchant risk from repudiation and chargebacks (CNP fraud); fees; **social equity**: people without cards (young, low-income, unbanked, rural, many in developing countries) can't buy, so a card requirement excludes them `[LT p.324–325]`.
> Vietnam: card penetration is relatively low, so the market built around **COD, e-wallets (MoMo, ZaloPay, ShopeePay) and QR bank transfers**. QR is significantly boosting e-wallet and A2A transactions `[ESEA p.36]`.

> [!success]- Solution 8
> *Marking guide (10):* four methods compared on four criteria 4 · cost reasoning with numbers 2 · five-step plan tailored to an SME 3 · conclusion 1.
> *Model:*
> - **Payments**: offer e-wallets plus VietQR as the default (low fees, fast, high reach), cards for tourists and premium buyers with 3-D Secure, and COD only in the first months or for first-time buyers (to reduce refusals, require prepayment for repeat COD refusers).
> - **Security plan**:
>   1. Risk assessment: customer data highest, then admin accounts, then payment keys.
>   2. Policy: no card data stored (use a PCI-DSS gateway), Decree 13 consent and privacy notice.
>   3. Implementation: TLS everywhere, MFA for admins, a SaaS platform with WAF/DDoS protection, automatic backups.
>   4. Organisation: one staff member owns security, phishing training, least-privilege access.
>   5. Audit: quarterly access-log review, an annual pen test from the SaaS vendor.

## Answer key: Check your understanding
> [!success]- Answers 1–18
> 1. Integrity, nonrepudiation, authenticity, confidentiality, privacy, availability.
> 2. Any two: remote and nearly anonymous; legitimate-looking identities; the Internet wasn't designed with commercial security; cross-border prosecution is hard `[LT p.276–277]`.
> 3. Any three: malware on VR endpoints; hardware endpoints; platform manipulation causing physical danger; harassment; identity and digital-currency theft; privacy and biometric tracking `[LT p.301]`.
> 4. Client, server, communications pipeline `[S8b s.5]`.
> 5. Spear phishing = targeted phishing; vishing = voice phishing; smishing = SMS phishing `[S8b s.9, s.12]`.
> 6. Any five from Lesson 9.2's list.
> 7. Message integrity, nonrepudiation, authentication, confidentiality `[S8b s.15]`.
> 8. The **recipient's** public key `[S8b s.17]`.
> 9. Public-key crypto is slow. The envelope encrypts the document with a fast symmetric key and only that small key with public-key crypto, solving both speed and key distribution `[S8b s.21]`.
> 10. Any four: subject name, subject's public key, serial number, issue and expiry dates, CA's digital signature, other info `[S8b s.23]`.
> 11. Risk assessment; security policy; implementation plan; security organisation; security audit.
> 12. E.g. firewalls filter packets by policy (mostly inbound protection); proxies mediate and hide internal clients' outbound requests and can cache and filter content `[LT p.312–314]`.
> 13. The client generates a session key, encrypts it with the server's public key (digital envelope) and sends it. Both then use the symmetric session key `[S8b s.27]`.
> 14. Consumer, merchant, clearinghouse, merchant (acquiring) bank, card-issuing bank `[LT p.323]`.
> 15. Security, merchant risk, cost, social equity (people without cards are excluded) `[S8a s.3]` `[LT p.324]`.
> 16. NFC = short-range wireless tap between the phone and a terminal; QR = scanning a 2D code to authorise payment from a wallet or bank account `[LT p.327]`.
> 17. The Law on E-Transactions 2023 (No. 20/2023/QH15), effective 1 July 2024 [Added context].
> 18. An e-signature is any electronic data identifying and approving a signer. A digital signature is a PKI-based e-signature backed by a CA certificate.

## Glossary (new terms)
| Term | Meaning | Source |
|---|---|---|
| Integrity / nonrepudiation / authenticity / confidentiality / privacy / availability | The six dimensions of e-commerce security | `[S8b s.3]` `[LT p.279]` |
| Malware: virus, worm, Trojan horse, ransomware, backdoor, bot/botnet, exploit kit, drive-by download | Types of malicious code | `[S8b s.8]` `[LT §5.2]` |
| PUP (adware, spyware, browser parasite) | Potentially unwanted programs | `[S8b s.9]` |
| Phishing / spear phishing / social engineering | Deceptive attempts to obtain information / targeted version / manipulating people | `[S8b s.9]` |
| Vishing / smishing / madware | Voice phishing / SMS phishing / mobile adware | `[S8b s.12]` |
| Hacker / cracker / hacktivism / cybervandalism | Unauthorised access; criminal hacker; political hacking; defacing sites | `[S8b s.10]` |
| Spoofing / pharming / link farm | Forged identity / redirect to fake site / link-manipulation sites | `[S8b s.11]` `[LT p.292]` |
| Sniffing / man-in-the-middle | Eavesdropping / intercepting communications | `[S8b s.12]` `[LT p.292]` |
| DoS / DDoS | (Distributed) denial of service | `[S8b s.11]` |
| Insider attack | Attack by employees or insiders | `[S8b s.12]` |
| Encryption / cipher text | Transforming data so only sender and receiver can read it / encrypted text | `[S8b s.15]` |
| Symmetric-key cryptography (DES, AES) | One shared key for encryption and decryption | `[S8b s.16]` |
| Public-key cryptography / public key / private key | Asymmetric key pair | `[S8b s.17]` |
| Hash function / hash (message) digest | Algorithm producing a fixed-length fingerprint of a message | `[S8b s.19]` |
| Digital signature (chữ ký số) | Signed digest using the sender's private key | `[S8b s.19–20]` |
| Digital envelope | Symmetric session key sent encrypted with the recipient's public key | `[S8b s.21]` |
| Digital certificate / CA / PKI / PGP | Certificate binding identity to a public key / issuer / infrastructure / e-mail encryption package | `[S8b s.23]` |
| SSL/TLS / session key | Secure negotiated client–server channel / temporary symmetric key | `[S8b s.26–27]` |
| VPN / WPA2 | Secure remote access / Wi-Fi security standard | `[S8b s.26]` |
| Firewall (packet filter, application gateway, NGFW) | Filters packets by security policy | `[S8b s.28]` |
| Proxy server | Mediates clients' Internet communications | `[S8b s.28]` `[LT p.313]` |
| IDS / IPS | Intrusion detection / prevention systems | `[S8b s.28]` |
| Risk assessment / security policy / security organisation / security audit | Security-plan steps | `[S8b s.32–33]` |
| Access controls / authentication / biometrics / authorisation | Who may access / verifying identity / physical traits / what each user may do | `[S8b s.32]` |
| CNP (card-not-present) / MOTO | Card transactions without the physical card | `[LT p.323]` |
| Merchant account / clearinghouse / issuing bank / acquiring bank | Card-payment parties | `[LT p.323]` |
| Chargeback / repudiation | Reversal of a card charge after a dispute | `[LT p.324]` |
| Social equity (payments) | Exclusion of people without credit cards | `[LT p.324]` |
| Online stored-value system | PayPal-type payments from a balance or linked account | `[S8a s.5]` |
| NFC / QR code payment / mobile wallet | Mobile payment technologies | `[S8a s.6]` `[LT p.327]` |
| Digital cash / virtual currency / cryptocurrency / blockchain | Payment tokens and ledgers | `[S8a s.7]` `[LT p.328]` |
| EBPP (biller-direct, consolidator) | Online bill presentment and payment models | `[S8a s.8–9]` |
| Collection / letter of credit / remittance / letter of guarantee | B2B and trade payment instruments | `[S8a s.2]` + [Added context] |
| MDR | Merchant discount rate (fee on card/e-wallet payments) | `[ESEA p.36]` |
| E-contract / electronic signature | Contract formed by data messages / electronic signing data | [Added context] |
