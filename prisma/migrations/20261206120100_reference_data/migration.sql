-- ═══ Reference data ═══════════════════════════════════════════════════════════

-- Species names in Bangla.
UPDATE "pet_categories" SET "name_bn" = CASE "code"
  WHEN 'DOG' THEN 'কুকুর' WHEN 'CAT' THEN 'বিড়াল' WHEN 'BIRD' THEN 'পাখি' WHEN 'FISH' THEN 'মাছ'
  WHEN 'RABBIT' THEN 'খরগোশ' WHEN 'HAMSTER' THEN 'হ্যামস্টার' WHEN 'GUINEA_PIG' THEN 'গিনিপিগ'
  WHEN 'TURTLE' THEN 'কচ্ছপ' WHEN 'REPTILE' THEN 'সরীসৃপ' WHEN 'HORSE' THEN 'ঘোড়া' ELSE 'অন্যান্য' END;

-- Common breeds (Bangladesh-relevant first).
INSERT INTO "breeds" ("id", "category_id", "name", "sort_order")
SELECT gen_random_uuid(), c."id", b.name, b.ord FROM "pet_categories" c
JOIN (VALUES
  ('DOG','Deshi (Local)',1),('DOG','German Shepherd',2),('DOG','Labrador Retriever',3),('DOG','Golden Retriever',4),
  ('DOG','Siberian Husky',5),('DOG','Pomeranian',6),('DOG','Rottweiler',7),('DOG','Beagle',8),('DOG','Shih Tzu',9),
  ('DOG','Pug',10),('DOG','Dobermann',11),('DOG','Spitz',12),('DOG','Mixed',98),('DOG','Other',99),
  ('CAT','Deshi (Local)',1),('CAT','Persian',2),('CAT','Siamese',3),('CAT','British Shorthair',4),('CAT','Maine Coon',5),
  ('CAT','Bengal',6),('CAT','Ragdoll',7),('CAT','Mixed',98),('CAT','Other',99),
  ('BIRD','Budgerigar',1),('BIRD','Cockatiel',2),('BIRD','Lovebird',3),('BIRD','Pigeon',4),('BIRD','Parrot',5),
  ('BIRD','Finch',6),('BIRD','Myna',7),('BIRD','Other',99),
  ('RABBIT','Local',1),('RABBIT','Netherland Dwarf',2),('RABBIT','Holland Lop',3),('RABBIT','Lionhead',4),('RABBIT','Other',99),
  ('FISH','Goldfish',1),('FISH','Betta',2),('FISH','Guppy',3),('FISH','Koi',4),('FISH','Arowana',5),('FISH','Other',99)
) AS b(code, name, ord) ON b.code = c."code";

-- Starter routines per species and age band.
INSERT INTO "routine_templates" ("id","category_id","min_age_months","max_age_months","title","title_bn","type","emoji","frequency","days_of_week","times","notes","sort_order")
SELECT gen_random_uuid(), c."id", t.min_age, t.max_age, t.title, t.title_bn, t.type::"RoutineType", t.emoji, t.freq::"RoutineFrequency", t.days::int[], t.times::text[], t.notes, t.ord
FROM "pet_categories" c JOIN (VALUES
  ('DOG',NULL,6,'Puppy meal','কুকুরছানার খাবার','FEEDING','🍖','DAILY','{}','{07:00,12:00,17:00,21:00}','Small portions, 4 times a day',1),
  ('DOG',7,NULL,'Meal','খাবার','FEEDING','🍖','DAILY','{}','{08:00,19:00}',NULL,1),
  ('DOG',NULL,NULL,'Fresh water','পরিষ্কার পানি','WATER','💧','DAILY','{}','{08:00,18:00}',NULL,2),
  ('DOG',NULL,NULL,'Walk','হাঁটা','WALK','🦮','DAILY','{}','{07:30,18:30}',NULL,3),
  ('DOG',NULL,NULL,'Play time','খেলার সময়','PLAY','🎾','DAILY','{}','{16:00}',NULL,4),
  ('DOG',NULL,NULL,'Brushing','ব্রাশ করা','GROOMING','🪮','WEEKLY','{3,6}','{10:00}',NULL,5),
  ('DOG',NULL,NULL,'Bath','গোসল','BATH','🛁','WEEKLY','{7}','{11:00}',NULL,6),
  ('CAT',NULL,6,'Kitten meal','বিড়ালছানার খাবার','FEEDING','🐟','DAILY','{}','{07:00,12:00,17:00,21:00}',NULL,1),
  ('CAT',7,NULL,'Meal','খাবার','FEEDING','🐟','DAILY','{}','{08:00,20:00}',NULL,1),
  ('CAT',NULL,NULL,'Fresh water','পরিষ্কার পানি','WATER','💧','DAILY','{}','{08:00,20:00}',NULL,2),
  ('CAT',NULL,NULL,'Clean litter box','লিটার বক্স পরিষ্কার','LITTER','🧹','DAILY','{}','{09:00,21:00}',NULL,3),
  ('CAT',NULL,NULL,'Play time','খেলার সময়','PLAY','🧶','DAILY','{}','{18:00}',NULL,4),
  ('CAT',NULL,NULL,'Brushing','ব্রাশ করা','GROOMING','🪮','WEEKLY','{2,5}','{10:00}',NULL,5),
  ('BIRD',NULL,NULL,'Seeds and fruit','বীজ ও ফল','FEEDING','🌾','DAILY','{}','{07:00,17:00}',NULL,1),
  ('BIRD',NULL,NULL,'Fresh water','পরিষ্কার পানি','WATER','💧','DAILY','{}','{07:00}',NULL,2),
  ('BIRD',NULL,NULL,'Clean the cage','খাঁচা পরিষ্কার','GROOMING','🧹','WEEKLY','{1,4}','{09:00}',NULL,3),
  ('RABBIT',NULL,NULL,'Hay and greens','খড় ও সবজি','FEEDING','🥕','DAILY','{}','{08:00,18:00}',NULL,1),
  ('RABBIT',NULL,NULL,'Fresh water','পরিষ্কার পানি','WATER','💧','DAILY','{}','{08:00}',NULL,2),
  ('RABBIT',NULL,NULL,'Exercise time','ব্যায়াম','PLAY','🐇','DAILY','{}','{17:00}',NULL,3),
  ('FISH',NULL,NULL,'Feeding','খাবার','FEEDING','🐠','DAILY','{}','{09:00,19:00}',NULL,1),
  ('FISH',NULL,NULL,'Water change','পানি বদল','WATER_CHANGE','🪣','WEEKLY','{6}','{10:00}','Change 20-25% of the water',2)
) AS t(code,min_age,max_age,title,title_bn,type,emoji,freq,days,times,notes,ord) ON t.code = c."code";

-- Plans (placeholder BDT prices until the Pricing Strategy is final). Prices in paisa.
UPDATE "plans" SET "is_active" = false WHERE "code" IN ('PREMIUM_MONTHLY', 'PREMIUM_YEARLY');
INSERT INTO "plans" ("id","code","name","description","audience","price_minor","currency","interval","features","entitlements","trial_days","sort_order","updated_at") VALUES
  (gen_random_uuid(),'FREE','Free','One pet with routines, logs and health records','PET_PARENT',0,'BDT','MONTH',
    ARRAY['1 pet','Routines & reminders','Daily log','Health records'],
    '{"maxPets":1,"householdMembers":1,"sense":false,"senseChat":false,"weeklyPatterns":false}',0,0,CURRENT_TIMESTAMP),
  (gen_random_uuid(),'PET_PLUS_MONTHLY','Pet Plus','Multiple pets, family sharing and Sense insights','PET_PARENT',19900,'BDT','MONTH',
    ARRAY['Up to 10 pets','Family sharing','Sense predictions','Weekly patterns'],
    '{"maxPets":10,"householdMembers":6,"sense":true,"senseChat":true,"weeklyPatterns":true}',15,10,CURRENT_TIMESTAMP),
  (gen_random_uuid(),'PET_PLUS_YEARLY','Pet Plus (yearly)','Pet Plus billed yearly','PET_PARENT',199000,'BDT','YEAR',
    ARRAY['Up to 10 pets','Family sharing','Sense predictions','Weekly patterns'],
    '{"maxPets":10,"householdMembers":6,"sense":true,"senseChat":true,"weeklyPatterns":true}',15,20,CURRENT_TIMESTAMP),
  (gen_random_uuid(),'VET_INDEPENDENT_MONTHLY','Independent Vet','Profile, bookings, chat consults and analytics','VET',99900,'BDT','MONTH',
    ARRAY['Listed in Find a vet','Online bookings','Chat consults','Earnings analytics'],
    '{"analytics":true,"staffSeats":0,"chambers":3}',30,30,CURRENT_TIMESTAMP),
  (gen_random_uuid(),'CLINIC_BASIC_MONTHLY','Clinic Basic','Up to 3 vets and a receptionist','CLINIC',299900,'BDT','MONTH',
    ARRAY['Up to 3 vets','1 receptionist','Clinic calendar','Shared records'],
    '{"analytics":false,"staffSeats":4,"vetSeats":3,"chambers":2}',14,40,CURRENT_TIMESTAMP),
  (gen_random_uuid(),'CLINIC_PRO_MONTHLY','Clinic Pro','Larger teams with revenue reports','CLINIC',599900,'BDT','MONTH',
    ARRAY['Up to 10 vets','5 staff seats','Revenue reports','Priority support'],
    '{"analytics":true,"staffSeats":15,"vetSeats":10,"chambers":10}',14,50,CURRENT_TIMESTAMP);

-- Shop categories.
INSERT INTO "product_categories" ("id","name","name_bn","slug","sort_order") VALUES
  (gen_random_uuid(),'Food','খাবার','food',1),
  (gen_random_uuid(),'Treats','ট্রিটস','treats',2),
  (gen_random_uuid(),'Health & Medicine','স্বাস্থ্য ও ওষুধ','health',3),
  (gen_random_uuid(),'Grooming','গ্রুমিং','grooming',4),
  (gen_random_uuid(),'Toys','খেলনা','toys',5),
  (gen_random_uuid(),'Accessories','এক্সেসরিজ','accessories',6),
  (gen_random_uuid(),'Litter & Hygiene','লিটার ও পরিচ্ছন্নতা','litter',7),
  (gen_random_uuid(),'Aquarium','অ্যাকুয়ারিয়াম','aquarium',8),
  (gen_random_uuid(),'Cages & Beds','খাঁচা ও বিছানা','beds',9);

-- Platform settings (editable from the Admin Panel).
INSERT INTO "system_settings" ("key","value","updated_at") VALUES
  ('maintenance', '{"enabled":false,"message":null}', CURRENT_TIMESTAMP),
  ('commission', '{"consultPercent":15,"shopPercent":10}', CURRENT_TIMESTAMP),
  ('delivery', '{"insideDhakaMinor":6000,"outsideDhakaMinor":12000,"freeOverMinor":200000}', CURRENT_TIMESTAMP),
  ('booking', '{"holdMinutes":15,"cancelFreeHours":6,"rescheduleMinHours":3,"reminderMinutesBefore":[1440,60]}', CURRENT_TIMESTAMP),
  ('payouts', '{"scheduleDays":7,"minimumMinor":50000}', CURRENT_TIMESTAMP),
  ('referral', '{"rewardPlanCode":"PET_PLUS_MONTHLY","rewardDays":30,"maxRewardsPerUser":12}', CURRENT_TIMESTAMP),
  ('sms', '{"dailyLimitPerNumber":10,"dailyLimitTotal":5000,"costAlertSegments":4000}', CURRENT_TIMESTAMP);

INSERT INTO "feature_flags" ("id","key","description","enabled","apps","rollout_percent","updated_at") VALUES
  (gen_random_uuid(),'sense','Sense predictions and insights',true,ARRAY['CONSUMER']::"ClientApp"[],100,CURRENT_TIMESTAMP),
  (gen_random_uuid(),'ask_sense','Ask Sense guidance chat',true,ARRAY['CONSUMER']::"ClientApp"[],100,CURRENT_TIMESTAMP),
  (gen_random_uuid(),'shop','Pawly shop',true,ARRAY['CONSUMER']::"ClientApp"[],100,CURRENT_TIMESTAMP),
  (gen_random_uuid(),'vet_booking','Find a vet and booking',true,ARRAY['CONSUMER','VET']::"ClientApp"[],100,CURRENT_TIMESTAMP),
  (gen_random_uuid(),'referrals','Invite friends',true,ARRAY['CONSUMER']::"ClientApp"[],100,CURRENT_TIMESTAMP);

INSERT INTO "app_version_policies" ("id","app","platform","min_version","latest_version","updated_at") VALUES
  (gen_random_uuid(),'CONSUMER','IOS','1.0.0','1.0.0',CURRENT_TIMESTAMP),
  (gen_random_uuid(),'CONSUMER','ANDROID','1.0.0','1.0.0',CURRENT_TIMESTAMP),
  (gen_random_uuid(),'VET','IOS','1.0.0','1.0.0',CURRENT_TIMESTAMP),
  (gen_random_uuid(),'VET','ANDROID','1.0.0','1.0.0',CURRENT_TIMESTAMP),
  (gen_random_uuid(),'SELLER','IOS','1.0.0','1.0.0',CURRENT_TIMESTAMP),
  (gen_random_uuid(),'SELLER','ANDROID','1.0.0','1.0.0',CURRENT_TIMESTAMP);

-- Ledger accounts that always exist (payee accounts are created on demand).
INSERT INTO "ledger_accounts" ("id","code","name","type") VALUES
  (gen_random_uuid(),'platform:cash:BKASH','bKash clearing','ASSET'),
  (gen_random_uuid(),'platform:cash:NAGAD','Nagad clearing','ASSET'),
  (gen_random_uuid(),'platform:cash:SSLCOMMERZ','SSLCommerz clearing','ASSET'),
  (gen_random_uuid(),'platform:cash:MOCK','Mock provider clearing (non-production)','ASSET'),
  (gen_random_uuid(),'platform:cash:CASH_ON_DELIVERY','Cash on delivery receivable','ASSET'),
  (gen_random_uuid(),'platform:bank','Platform bank account','ASSET'),
  (gen_random_uuid(),'platform:revenue:commission','Commission revenue','REVENUE'),
  (gen_random_uuid(),'platform:revenue:subscriptions','Subscription revenue','REVENUE'),
  (gen_random_uuid(),'platform:revenue:delivery','Delivery fee revenue','REVENUE'),
  (gen_random_uuid(),'platform:expense:discounts','Platform-funded discounts','EXPENSE');

-- Existing users are pet parents and verified by email.
UPDATE "users" SET "roles" = ARRAY['PET_PARENT']::"UserRole"[] WHERE cardinality("roles") = 0;
