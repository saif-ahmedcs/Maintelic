import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Asset } from '../../assets/entities/asset.entity';
import { decimalTransformer } from '../../common/transformers/decimal.transformer';

export const TELEMETRY_READING_NATURAL_KEY_INDEX =
  'UQ_telemetry_readings_asset_id_recorded_at';

@Entity('telemetry_readings')
@Index(TELEMETRY_READING_NATURAL_KEY_INDEX, ['assetId', 'recordedAt'], {
  unique: true,
})
@Index('IDX_telemetry_readings_recorded_at', ['recordedAt'])
export class TelemetryReading {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Asset, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'asset_id' })
  asset: Asset;

  @Column({ name: 'asset_id', type: 'uuid' })
  assetId: string;

  @Column({
    type: 'numeric',
    precision: 8,
    scale: 2,
    transformer: decimalTransformer,
  })
  temperature: number;

  @Column({
    type: 'numeric',
    precision: 8,
    scale: 2,
    transformer: decimalTransformer,
  })
  vibration: number;

  @Column({
    type: 'numeric',
    precision: 8,
    scale: 2,
    transformer: decimalTransformer,
  })
  pressure: number;

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt: Date;

  @CreateDateColumn({ name: 'ingested_at', type: 'timestamptz' })
  ingestedAt: Date;
}
