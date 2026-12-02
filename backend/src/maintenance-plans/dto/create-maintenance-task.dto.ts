import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class CreateMaintenanceTaskDto {
  @ApiProperty({
    example: 'Check lubrication',
    description:
      'What to do. Surrounding whitespace is trimmed; the task is appended ' +
      "after the plan's existing tasks.",
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  description: string;
}
