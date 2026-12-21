import { RESTAURANT_SETTINGS } from '../data/restaurantConfig';
import type { MenuCategory, MenuItem, ModifierGroup, Order } from '../types/menu';
import { nowTimeStr } from '../utils/id';
import { createBatchPricingSnapshot } from '../utils/pricing';

export const MODIFIER_GROUPS: ModifierGroup[] = [
  {
    id: 'mg_bread',
    name: 'نوع الخبز',
    required: true,
    min: 1,
    max: 1,
    active: true,
    options: [
      { id: 'opt_brioche', name: 'خبز بريوش', price: 0 },
      { id: 'opt_sesame', name: 'خبز بالسمسم', price: 0 },
      { id: 'opt_gf', name: 'خبز خالي من الجلوتين', price: 15 },
    ],
  },
  {
    id: 'mg_addons',
    name: 'إضافات البرجر',
    required: false,
    min: 0,
    max: 3,
    active: true,
    options: [
      { id: 'opt_cheese', name: 'جبنة شيدر إضافية', price: 15 },
      { id: 'opt_mush', name: 'مشروم سوتيه', price: 20 },
      { id: 'opt_jalapeno', name: 'هلابينو حار', price: 0 },
      { id: 'opt_sauce', name: 'صوص سهرانين الخاص', price: 10 },
    ],
  },
  {
    id: 'mg_milk',
    name: 'نوع الحليب',
    required: true,
    min: 1,
    max: 1,
    active: true,
    options: [
      { id: 'opt_full', name: 'حليب كامل الدسم', price: 0 },
      { id: 'opt_skim', name: 'حليب قليل الدسم', price: 0 },
      { id: 'opt_almond', name: 'حليب لوز', price: 20 },
    ],
  },
];

export const MENU_CATEGORIES: MenuCategory[] = [
  { id: 'fastfood', titleAr: 'أكلات سريعة', titleEn: 'Fast Food', icon: 'fa-burger', order: 1 },
  { id: 'specialties', titleAr: 'أطباق مميزة', titleEn: 'Spécialités', icon: 'fa-utensils', order: 2 },
  { id: 'appetizers', titleAr: 'المقبلات', titleEn: 'Appetizers', icon: 'fa-bowl-food', order: 3 },
  { id: 'drinks', titleAr: 'المشروبات', titleEn: 'Drinks', icon: 'fa-mug-hot', order: 4 },
  { id: 'desserts', titleAr: 'الحلويات', titleEn: 'Desserts', icon: 'fa-cake-candles', order: 5 },
];

export const MENU_ITEMS: MenuItem[] = [
  {
    id: 'ff1',
    categoryId: 'fastfood',
    order: 1,
    name: 'برجر سهرانين خاص',
    desc: 'لحم أنجوس مشوي، جبنة شيدر ذائبة، خس، طماطم وصوص خاص مع بطاطس.',
    price: 120,
    prepTime: '15-20 دقيقة',
    available: true,
    outOfStock: false,
    availableHours: 'طوال اليوم',
    img: 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=400&q=80',
    sizes: [
      { id: 'sz_reg', name: 'عادي', price: 120 },
      { id: 'sz_dbl', name: 'دبل', price: 160 },
    ],
    modifierGroupIds: ['mg_bread', 'mg_addons'],
  },
  {
    id: 'ff2',
    categoryId: 'fastfood',
    order: 2,
    name: 'كلوب ساندوتش دجاج',
    desc: 'ثلاث طبقات توست محمص مع دجاج مدخن، جبنة، خس وطماطم مع بطاطس.',
    price: 140,
    prepTime: '12-15 دقيقة',
    available: true,
    outOfStock: false,
    availableHours: 'طوال اليوم',
    img: 'https://images.unsplash.com/photo-1528735602780-2552fd46c7af?auto=format&fit=crop&w=400&q=80',
    sizes: [],
    modifierGroupIds: [],
  },
  {
    id: 'sp1',
    categoryId: 'specialties',
    order: 1,
    name: 'ستيك ريب آي مشوي',
    desc: 'قطعة ستيك فاخرة تقدم مع بطاطس بيوريه وصوص الفلفل الأسود.',
    price: 360,
    prepTime: '25-30 دقيقة',
    available: true,
    outOfStock: false,
    availableHours: 'من 1:00 م - 12:00 ص',
    img: 'https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=400&q=80',
    sizes: [
      { id: 'sz_250', name: '250 جرام', price: 360 },
      { id: 'sz_350', name: '350 جرام', price: 450 },
    ],
    modifierGroupIds: [],
  },
  {
    id: 'sp2',
    categoryId: 'specialties',
    order: 2,
    name: 'باستا ألفريدو بالدجاج',
    desc: 'مكرونة فيتوتشيني مع صوص الكريمة الغني وصدور دجاج مشوية وجبنة بارميزان.',
    price: 195,
    prepTime: '18-22 دقيقة',
    available: true,
    outOfStock: true,
    availableHours: 'طوال اليوم',
    img: 'https://images.unsplash.com/photo-1621996346565-e3d5d6281298?auto=format&fit=crop&w=400&q=80',
    sizes: [],
    modifierGroupIds: [],
  },
  {
    id: 'ap1',
    categoryId: 'appetizers',
    order: 1,
    name: 'بطاطس بالجبنة والهلابينو',
    desc: 'بطاطس مقلية مقرمشة مغطاة بصوص الجبنة الشيدر الساخنة وفلفل الهلابينو.',
    price: 85,
    prepTime: '10 دقائق',
    available: true,
    outOfStock: false,
    availableHours: 'طوال اليوم',
    img: 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?auto=format&fit=crop&w=400&q=80',
    sizes: [],
    modifierGroupIds: [],
  },
  {
    id: 'dr1',
    categoryId: 'drinks',
    order: 1,
    name: 'لاتيه إسباني بارد',
    desc: 'إسبريسو غني مع حليب بارد ولمسة حليب مكثف محلى.',
    price: 75,
    prepTime: '5-7 دقائق',
    available: true,
    outOfStock: false,
    availableHours: 'طوال اليوم',
    img: 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?auto=format&fit=crop&w=400&q=80',
    sizes: [
      { id: 'sz_sm', name: 'صغير', price: 65 },
      { id: 'sz_md', name: 'متوسط', price: 75 },
      { id: 'sz_lg', name: 'كبير', price: 90 },
    ],
    modifierGroupIds: ['mg_milk'],
  },
  {
    id: 'dr2',
    categoryId: 'drinks',
    order: 2,
    name: 'موهيتو باشن فروت',
    desc: 'مزيج منعش من الباشن فروت، النعناع الطازج، الليمون والصودا.',
    price: 80,
    prepTime: '5 دقائق',
    available: true,
    outOfStock: false,
    availableHours: 'طوال اليوم',
    img: 'https://images.unsplash.com/photo-1551538827-9c037cb4f32a?auto=format&fit=crop&w=400&q=80',
    sizes: [],
    modifierGroupIds: [],
  },
  {
    id: 'ds1',
    categoryId: 'desserts',
    order: 1,
    name: 'مولتن كيك شوكولاتة',
    desc: 'كيك شوكولاتة دافئ بحشوة غنية يقدم مع بولة آيس كريم فانيليا.',
    price: 120,
    prepTime: '12-15 دقيقة',
    available: true,
    outOfStock: false,
    availableHours: 'طوال اليوم',
    img: 'https://images.unsplash.com/photo-1624353365286-3f8d62daad51?auto=format&fit=crop&w=400&q=80',
    sizes: [],
    modifierGroupIds: [],
  },
];

export function createInitialDemoOrderForTable(tableId: string): Order[] {
  if (tableId !== 't_7') return [];
  const time = nowTimeStr();
  const iso = new Date().toISOString();
  const items = [
    {
      orderItemId: 'oi_demo_1',
      cartItemId: 'ci_demo_1',
      itemId: 'ff1',
      name: 'برجر سهرانين خاص',
      img: 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=400&q=80',
      sizeName: 'دبل',
      unitPrice: 175,
      qty: 1,
      status: 'preparing' as const,
      statusUpdatedAt: time,
      modifiers: [
        { name: 'خبز بريوش', price: 0 },
        { name: 'جبنة شيدر إضافية', price: 15 },
      ],
      note: 'بدون بصل',
    },
  ];

  return [
    {
      id: 'ORD-1001',
      cycleId: 'cycle_t_7_demo',
      tableId: 't_7',
      createdAt: time,
      createdAtIso: iso,
      status: 'preparing',
      couponCode: null,
      batches: [
        {
          id: 'B-1',
          batchNumber: 1,
          idempotencyKey: 'idem_demo_b1',
          sentAt: time,
          sentAtIso: iso,
          status: 'preparing',
          items,
          pricingSnapshot: createBatchPricingSnapshot(
            items,
            RESTAURANT_SETTINGS,
            null
          ),
        },
      ],
    },
  ];
}
