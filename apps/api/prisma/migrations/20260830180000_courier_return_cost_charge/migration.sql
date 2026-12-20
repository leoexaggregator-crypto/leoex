-- The carrier's charge for bringing a refused parcel back: a real cost with no customer line against it.
ALTER TYPE "ChargeType" ADD VALUE IF NOT EXISTS 'COURIER_RETURN_COST';
