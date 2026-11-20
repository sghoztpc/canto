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

