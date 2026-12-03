import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditModule } from '../audit/audit.module';
import { InventoryModule } from '../inventory/inventory.module';
import { AssetHistoryModule } from '../asset-history/asset-history.module';
import { UsersModule } from '../users/users.module';
import { WorkOrderPart } from './entities/work-order-part.entity';
import { WorkOrder } from './entities/work-order.entity';
import { WorkOrdersController } from './work-orders.controller';
import { WorkOrdersService } from './work-orders.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([WorkOrder, WorkOrderPart]),
    AuditModule,
    InventoryModule,
    AssetHistoryModule,
    NotificationsModule,
    UsersModule,
  ],
  controllers: [WorkOrdersController],
  providers: [WorkOrdersService],
  exports: [WorkOrdersService],
})
export class WorkOrdersModule {}
