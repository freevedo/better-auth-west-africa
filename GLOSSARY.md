# Better Auth West Africa

Phone sign-in for West African apps built on Better Auth, where people identify themselves by phone number rather than email.

## Language

**Provider**:
A company that delivers our SMS to phones, such as Orange.
_Avoid_: Gateway, carrier, operator

**Network**:
The mobile operator a recipient's number belongs to, such as Orange, Moov or Telecel. One Provider can reach several Networks.
_Avoid_: Provider, carrier

**Code**:
The short-lived digits sent to a phone number to prove that its holder is present.
_Avoid_: PIN, password, token

**Bundle**:
A prepaid quantity of SMS bought from a Provider, with an expiry date.
_Avoid_: Pack, plan, credit

**Supported Country**:
A country whose numbers may receive a Code because delivery there has been tested by someone. Burkina Faso (+226) is the first.
_Avoid_: Allowed prefix, region

**Sender Name**:
The approved name a recipient sees as the author of an SMS. It is granted by the Provider and is not a login or username.
_Avoid_: Username, sender ID, sender

**Balance**:
The number of SMS left to send with a Provider, and the date they expire.
_Avoid_: Credit, quota

**Daily Cap**:
The most SMS an app may send in one day across all recipients. Once reached, no Code is sent to anyone until the next day.
_Avoid_: Budget, spending limit, quota

**Send Limit**:
The most Codes one phone number or one IP address may request in a period.
_Avoid_: Daily cap, quota

**Placeholder Email**:
An undeliverable address given to a user who signed up by phone only. It never contains the phone number.
_Avoid_: Temp email, fake email
