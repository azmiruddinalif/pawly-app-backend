import { type HealthRecord, HealthRecordType, type Pet, type PetCategory } from '@prisma/client';
import { DateTime } from 'luxon';
import { fromDbDate } from '../../common/time/local-date';
import { type HealthInfoDto, type HealthRecordDto } from './dto/health-record.dto';
import { type PetAgeDto, type PetDto } from './dto/pet.dto';
import { type PetCategoryDto } from './dto/pet-category.dto';

export function toCategoryDto(category: PetCategory): PetCategoryDto {
  return {
    id: category.id,
    code: category.code,
    name: category.name,
    nameBn: category.nameBn,
    emoji: category.emoji,
  };
}

export function ageFrom(birthDate: Date, today: string): PetAgeDto {
  const diff = DateTime.fromISO(today, { zone: 'utc' })
    .diff(DateTime.fromJSDate(birthDate, { zone: 'utc' }), ['years', 'months'])
    .toObject();
  const years = Math.max(0, Math.floor(diff.years ?? 0));
  const months = Math.max(0, Math.floor(diff.months ?? 0));
  const parts = [
    years > 0 ? `${years} ${years === 1 ? 'yr' : 'yrs'}` : '',
    months > 0 || years === 0 ? `${months} ${months === 1 ? 'mo' : 'mos'}` : '',
  ].filter(Boolean);
  return { years, months, label: parts.join(' ') };
}

export function toPetDto(pet: Pet & { category: PetCategory }, today: string): PetDto {
  return {
    id: pet.id,
    name: pet.name,
    breed: pet.breed,
    category: toCategoryDto(pet.category),
    birthDate: pet.birthDate ? fromDbDate(pet.birthDate) : null,
    age: pet.birthDate ? ageFrom(pet.birthDate, today) : null,
    gender: pet.gender,
    weightKg: pet.weightKg === null ? null : pet.weightKg.toNumber(),
    imageUrl: pet.imageUrl,
    healthNote: pet.healthNote,
    neutered: pet.neutered,
    color: pet.color,
    microchipId: pet.microchipId,
    passportNumber: pet.passportNumber,
    registrationNo: pet.registrationNo,
    createdAt: pet.createdAt,
    updatedAt: pet.updatedAt,
  };
}

export function toHealthRecordDto(record: HealthRecord): HealthRecordDto {
  return {
    id: record.id,
    type: record.type,
    name: record.name,
    date: record.date ? fromDbDate(record.date) : null,
    nextDueDate: record.nextDueDate ? fromDbDate(record.nextDueDate) : null,
    endDate: record.endDate ? fromDbDate(record.endDate) : null,
    dosage: record.dosage,
    frequency: record.frequency,
    vetName: record.vetName,
    clinicName: record.clinicName,
    notes: record.notes,
    attachments: [],
    addedByVet: record.vetProfileId !== null,
    consultationId: record.consultationId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function toHealthInfoDto(records: HealthRecord[], note: string | null): HealthInfoDto {
  const ofType = (type: HealthRecordType): HealthRecordDto[] =>
    records.filter((record) => record.type === type).map(toHealthRecordDto);
  return {
    vaccines: ofType(HealthRecordType.VACCINE),
    injuries: ofType(HealthRecordType.INJURY),
    diseases: ofType(HealthRecordType.DISEASE),
    allergies: ofType(HealthRecordType.ALLERGY),
    note,
  };
}
