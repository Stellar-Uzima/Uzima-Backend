import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  OneToOne,
  JoinColumn,
  DeleteDateColumn,
  BeforeInsert,
  BeforeUpdate,
} from 'typeorm';
import * as crypto from 'crypto';
import { User } from './user.entity';

const AES_KEY_BYTES = 32;
const IV_LENGTH = 16;

function loadAesKey(): string {
  const rawKey = process.env.AES_KEY;
  if (!rawKey || Buffer.byteLength(rawKey, 'utf8') !== AES_KEY_BYTES) {
    throw new Error(
      'FATAL SECURITY CONFIGURATION: AES_KEY environment variable is required and must be exactly 32 bytes (AES-256).'
    );
  }
  return rawKey;
}

const AES_KEY = loadAesKey();

function encrypt(text: string): string | null {
  if (!text) return null;
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(AES_KEY, 'utf8'), iv);
  let encrypted = cipher.update(text);
  encrypted = Buffer.concat([encrypted, cipher.final()]);
  return iv.toString('hex') + ':' + encrypted.toString('hex');
}

@Entity('health_profiles')
export class HealthProfile {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @OneToOne(() => User)
  @JoinColumn()
  user: User;

  @Column('text', { array: true })
  healthGoals: string[];

  @Column({ nullable: true })
  chronicConditions: string | null; // AES encrypted

  @Column({ default: 'BOTH' })
  preferredHealerType: string;

  @Column({ default: 3 })
  dailyTaskTarget: number;

  @DeleteDateColumn()
  deletedAt: Date;

  @BeforeInsert()
  @BeforeUpdate()
  encryptChronicConditions() {
    if (this.chronicConditions) {
      this.chronicConditions = encrypt(this.chronicConditions);
    }
  }
}
