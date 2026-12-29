export const orderSystemConfig = [
    {
        name: '外部链接-已登陆',
        oderby: 1,
        isLoginForm: 1,
        queryId: 1,
        img: '1.png',
        type: 1,
        fields: [],
        // outLinks 是占位默认模板，供 appendOrderLanguage.js 在这条记录完全没有
        // 外链数据时"新建"用；link 是真实业务地址，脚本只在新建时写入一次，
        // 不会覆盖运营后续在后台手动改过的 link（按 link 去重，已存在的 link
        // 不会被脚本第二次写入，去重判断见 appendOrderLanguage.js）。
        outLinks: [{ name: 'Google', link: 'https://www.google.com/' }]
    },
    {
        name: '外部链接-未登陆',
        oderby: 2,
        isLoginForm: 0,
        queryId: 1,
        img: '2.png',
        type: 1,
        fields: [],
        outLinks: [{ name: 'Google', link: 'https://www.google.com/' }]
    },
    {
        name: '一对一客服-已登陆',
        oderby: 3,
        isLoginForm: 1,
        queryId: 2,
        img: '3.png',
        type: 2,
        fields: [
            { type: 'LongText', nameEn: 'Long Text', nameEs: 'Texto largo', nameBn: 'দীর্ঘ পাঠ্য', nameId: 'Teks Panjang' }
        ]
    },
    {
        name: '一对一客服-未登陆',
        oderby: 4,
        queryId: 2,
        isLoginForm: 0,
        img: '4.png',
        type: 2,
        fields: [
            { type: 'UserName', nameEn: 'User Name', nameEs: 'Nombre de usuario', nameBn: 'ব্যবহারকারীর নাম', nameId: 'Nama Pengguna' },
            { type: 'LongText', nameEn: 'Long Text', nameEs: 'Texto largo', nameBn: 'দীর্ঘ পাঠ্য', nameId: 'Teks Panjang' }
        ]
    },
    {
        name: '存款未到账自动化',
        oderby: 5,
        isLoginForm: 1,
        queryId: 4,
        img: '5.png',
        type: 4,
        fields: [
            { type: 'DepositOrderNo', nameEn: 'Deposit Order No', nameEs: 'Número de orden de depósito', nameBn: 'জমা অর্ডার নম্বর', nameId: 'Nomor Pesanan Deposit' },
            { type: 'OrderAmount', nameEn: 'Order Amount', nameEs: 'Monto de la orden', nameBn: 'অর্ডার পরিমাণ', nameId: 'Jumlah Pesanan' }
        ]
    },
    {
        name: '取款未到账',
        oderby: 6,
        isLoginForm: 1,
        queryId: 5,
        img: '6.png',
        type: 5,
        fields: [
            { type: 'WithdrawOrderNo', nameEn: 'Withdraw Order No', nameEs: 'Número de orden de retiro', nameBn: 'উত্তোলন অর্ডার নম্বর', nameId: 'Nomor Pesanan Penarikan' },
            { type: 'WithdrawAmount', nameEn: 'Withdraw Amount', nameEs: 'Monto de retiro', nameBn: 'উত্তোলন পরিমাণ', nameId: 'Jumlah Penarikan' }
        ]
    },
    {
        name: '修改真实姓名半自动',
        oderby: 7,
        queryId: 7,
        isLoginForm: 1,
        img: '7.png',
        type: 7,
        fields: [
            { type: 'RealName', nameEn: 'Real Name', nameEs: 'Nombre real', nameBn: 'প্রকৃত নাম', nameId: 'Nama Asli' }
        ]
    },
    {
        name: '修改登录密码半自动-已登陆',
        oderby: 8,
        queryId: 8,
        isLoginForm: 1,
        img: '8.png',
        type: 8,
        fields: [
            { type: 'NewPassword', nameEn: 'New Password', nameEs: 'Nueva contraseña', nameBn: 'নতুন পাসওয়ার্ড', nameId: 'Kata Sandi Baru' }
        ]
    },
    {
        name: '修改登录密码半自动-未登陆',
        oderby: 9,
        queryId: 8,
        isLoginForm: 0,
        img: '9.png',
        type: 8,
        fields: [
            { type: 'UserName', nameEn: 'User Name', nameEs: 'Nombre de usuario', nameBn: 'ব্যবহারকারীর নাম', nameId: 'Nama Pengguna' },
            { type: 'NewPassword', nameEn: 'New Password', nameEs: 'Nueva contraseña', nameBn: 'নতুন পাসওয়ার্ড', nameId: 'Kata Sandi Baru' }
        ]
    },
    {
        name: '忘记会员账号',
        oderby: 10,
        queryId: 9,
        isLoginForm: 0,
        img: '10.png',
        type: 9,
        fields: [
            { type: 'UserName', nameEn: 'User Name', nameEs: 'Nombre de usuario', nameBn: 'ব্যবহারকারীর নাম', nameId: 'Nama Pengguna' }
        ]
    },
    // {
    //     name: '',
    //     oderby: 11,
    //     isLoginForm: 0,
    //     img: '11.png',
    //     type: 10,
    //     fields: [
    //         { type: 'UserName', nameEn: 'User Name', nameEs: 'Nombre de usuario', nameBn: 'ব্যবহারকারীর নাম' }
    //     ]
    // },
    {
        name: '会员账号解冻半自动',
        oderby: 12,
        isLoginForm: 0,
        queryId: 10,
        img: '12.png',
        type: 10,
        fields: [
            { type: 'UserName', nameEn: 'User Name', nameEs: 'Nombre de usuario', nameBn: 'ব্যবহারকারীর নাম', nameId: 'Nama Pengguna' }
        ]
    },
    {
        name: '修改IFSC自动化',
        oderby: 13,
        queryId: 11,
        isLoginForm: 1,
        img: '13.png',
        type: 11,
        fields: [
            { type: 'BankAccountNumber', nameEn: 'Bank Account Number', nameEs: 'Número de cuenta bancaria', nameBn: 'ব্যাংক অ্যাকাউন্ট নম্বর', nameId: 'Nomor kartu bank' },
            { type: 'IFSC', nameEn: 'IFSC', nameEs: 'IFSC', nameBn: 'IFSC', nameId: 'IFSC' },
            { type: 'PhoneEmailCaptcha', nameEn: 'Phone/Email Captcha', nameEs: 'Captcha de teléfono/correo', nameBn: 'ফোন/ইমেইল ক্যাপচা', nameId: 'Kode Verifikasi Telepon/Email' }
        ]
    },
    {
        name: '修改银行名称自动化',
        oderby: 14,
        queryId: 12,
        isLoginForm: 1,
        img: '14.png',
        type: 12,
        fields: [
            { type: 'BankName', nameEn: 'Bank Name', nameEs: 'Nombre del banco', nameBn: 'ব্যাংকের নাম', nameId: 'Nama Bank' },
            { type: 'BankAccountNumber', nameEn: 'Bank Account Number', nameEs: 'Número de cuenta bancaria', nameBn: 'ব্যাংক অ্যাকাউন্ট নম্বর', nameId: 'Nomor kartu bank' },
            { type: 'PhoneEmailCaptcha', nameEn: 'Phone/Email Captcha', nameEs: 'Captcha de teléfono/correo', nameBn: 'ফোন/ইমেইল ক্যাপচা', nameId: 'Kode Verifikasi Telepon/Email' }
        ]
    },
    {
        name: '删除USDT半自动',
        oderby: 15,
        queryId: 13,
        isLoginForm: 1,
        img: '15.png',
        type: 13,
        fields: [
            { type: 'UsdtAddress', nameEn: 'USDT Address', nameEs: 'Dirección USDT', nameBn: 'USDT ঠিকানা', nameId: 'Alamat USDT' }
        ]
    },
    {
        name: '删除银行卡半自动',
        oderby: 16,
        queryId: 14,
        isLoginForm: 1,
        img: '16.png',
        type: 14,
        fields: [
            { type: 'BankAccountNumber', nameEn: 'Bank Account Number', nameEs: 'Número de cuenta bancaria', nameBn: 'ব্যাংক অ্যাকাউন্ট নম্বর', nameId: 'Nomor kartu bank' }
        ]
    },
    {
        name: '删除PIX自动化',
        isLoginForm: 1,
        queryId: 15,
        oderby: 17,
        img: '17.png',
        type: 15,
        fields: [
            { type: 'PixAccount', nameEn: 'Pix Account', nameEs: 'Cuenta Pix', nameBn: 'Pix অ্যাকাউন্ট', nameId: 'Akun Pix' },
            { type: 'PixType', nameEn: 'Pix Type', nameEs: 'Tipo de Pix', nameBn: 'Pix ধরন', nameId: 'Jenis Pix' },
            { type: 'PhoneEmailCaptcha', nameEn: 'Phone/Email Captcha', nameEs: 'Captcha de teléfono/correo', nameBn: 'ফোন/ইমেইল ক্যাপচা', nameId: 'Kode Verifikasi Telepon/Email' }
        ]
    },
    {
        name: '删除电子钱包半自动',
        isLoginForm: 1,
        queryId: 16,
        oderby: 18,
        img: '18.png',
        type: 16,
        fields: [
            { type: 'EWallet', nameEn: 'E-Wallet', nameEs: 'Billetera electrónica', nameBn: 'ই-ওয়ালেট', nameId: 'E-Wallet' }
        ]
    },
    {
        name: '新增USDT半自动',
        oderby: 19,
        queryId: 17,
        isLoginForm: 1,
        img: '19.png',
        type: 17,
        fields: [
            { type: 'UsdtAddress', nameEn: 'USDT Address', nameEs: 'Dirección USDT', nameBn: 'USDT ঠিকানা', nameId: 'Alamat USDT' }
        ]
    },
    {
        name: '删除银行卡自动化',
        oderby: 20,
        queryId: 18,
        isLoginForm: 1,
        img: '20.png',
        type: 18,
        fields: [
            { type: 'BankAccountNumber', nameEn: 'Bank Account Number', nameEs: 'Número de cuenta bancaria', nameBn: 'ব্যাংক অ্যাকাউন্ট নম্বর', nameId: 'Nomor kartu bank' },
            { type: 'PhoneEmailCaptcha', nameEn: 'Phone/Email Captcha', nameEs: 'Captcha de teléfono/correo', nameBn: 'ফোন/ইমেইল ক্যাপচা', nameId: 'Kode Verifikasi Telepon/Email' }
        ]
    },
    {
        name: '删除USDT自动化',
        oderby: 21,
        queryId: 19,
        isLoginForm: 1,
        img: '21.png',
        type: 19,
        fields: [
            { type: 'UsdtAddress', nameEn: 'USDT Address', nameEs: 'Dirección USDT', nameBn: 'USDT ঠিকানা', nameId: 'Alamat USDT' },
            { type: 'PhoneEmailCaptcha', nameEn: 'Phone/Email Captcha', nameEs: 'Captcha de teléfono/correo', nameBn: 'ফোন/ইমেইল ক্যাপচা', nameId: 'Kode Verifikasi Telepon/Email' }
        ]
    },
    {
        name: '删除电子钱包自动化',
        oderby: 22,
        queryId: 20,
        isLoginForm: 1,
        img: '22.png',
        type: 16,
        fields: [
            { type: 'EWallet', nameEn: 'E-Wallet', nameEs: 'Billetera electrónica', nameBn: 'ই-ওয়ালেট', nameId: 'E-Wallet' }
        ]
    },
    {
        name: '修改提现密码自动化',
        oderby: 23,
        queryId: 21,
        isLoginForm: 1,
        img: '23.png',
        type: 21,
        fields: [
            { type: 'NewWithdrawPassword', nameEn: 'New Withdraw Password', nameEs: 'Nueva contraseña de retiro', nameBn: 'নতুন উত্তোলন পাসওয়ার্ড', nameId: 'Kata Sandi Penarikan Baru' },
            { type: 'PhoneEmailCaptcha', nameEn: 'Phone/Email Captcha', nameEs: 'Captcha de teléfono/correo', nameBn: 'ফোন/ইমেইল ক্যাপচা', nameId: 'Kode Verifikasi Telepon/Email' }
        ]
    },
    {
        name: '修改提现密码半自动化',
        oderby: 24,
        queryId: 22,
        isLoginForm: 1,
        img: '24.png',
        type: 22,
        fields: [
            { type: 'NewWithdrawPassword', nameEn: 'New Withdraw Password', nameEs: 'Nueva contraseña de retiro', nameBn: 'নতুন উত্তোলন পাসওয়ার্ড', nameId: 'Kata Sandi Penarikan Baru' }
        ]
    },
    {
        name: '其他问题',
        oderby: 25,
        queryId: 3,
        isLoginForm: 1,
        img: '25.png',
        type: 3,
        fields: [
            { type: 'LongText', nameEn: 'Long Text', nameEs: 'Texto largo', nameBn: 'দীর্ঘ পাঠ্য', nameId: 'Teks Panjang' }
        ]
    },
    {
        name: 'USDT存款未到账自动化',
        oderby: 26,
        queryId: 23,
        isLoginForm: 1,
        img: '26.png',
        type: 23,
        fields: [
            { type: 'DepositOrderNo', nameEn: 'Deposit Order No', nameEs: 'Número de orden de depósito', nameBn: 'জমা অর্ডার নম্বর', nameId: 'Nomor Pesanan Deposit' },
            { type: 'OrderAmount', nameEn: 'Order Amount', nameEs: 'Monto de la orden', nameBn: 'অর্ডার পরিমাণ', nameId: 'Jumlah Pesanan' },
            { type: 'ImageUpload', nameEn: 'Image Upload', nameEs: 'Subir imagen', nameBn: 'ছবি আপলোড', nameId: 'Unggah Gambar' },
            { type: 'PdfUpload', nameEn: 'PDF Upload', nameEs: 'Subir PDF', nameBn: 'পিডিএফ আপলোড', nameId: 'Unggah PDF' },
            { type: 'VideoUpload', nameEn: 'Video Upload', nameEs: 'Subir video', nameBn: 'ভিডিও আপলোড', nameId: 'Unggah Video' },
            { type: 'FileUpload', nameEn: 'File Upload', nameEs: 'Subir archivo', nameBn: 'ফাইল আপলোড', nameId: 'Unggah File' }
        ]
    },
    {
        name: 'USDT取款未到账',
        oderby: 27,
        queryId: 24,
        isLoginForm: 1,
        img: '27.png',
        type: 24,
        fields: [
            { type: 'OrderAmount', nameEn: 'Order Amount', nameEs: 'Monto de la orden', nameBn: 'অর্ডার পরিমাণ', nameId: 'Jumlah Pesanan' },
            { type: 'ImageUpload', nameEn: 'Image Upload', nameEs: 'Subir imagen', nameBn: 'ছবি আপলোড', nameId: 'Unggah Gambar' },
            { type: 'WithdrawOrderNo', nameEn: 'Withdraw Order No', nameEs: 'Número de orden de retiro', nameBn: 'উত্তোলন অর্ডার নম্বর', nameId: 'Nomor Pesanan Penarikan' },
            { type: 'UsdtAddress', nameEn: 'USDT Address', nameEs: 'Dirección USDT', nameBn: 'USDT ঠিকানা', nameId: 'Alamat USDT' },
            { type: 'FileUpload', nameEn: 'File Upload', nameEs: 'Subir archivo', nameBn: 'ফাইল আপলোড', nameId: 'Unggah File' },
            { type: 'PdfUpload', nameEn: 'PDF Upload', nameEs: 'Subir PDF', nameBn: 'পিডিএফ আপলোড', nameId: 'Unggah PDF' },
            { type: 'VideoUpload', nameEn: 'Video Upload', nameEs: 'Subir video', nameBn: 'ভিডিও আপলোড', nameId: 'Unggah Video' }
        ]
    },
    {
        name: '修改银行信息',
        oderby: 28,
        queryId: 6,
        isLoginForm: 1,
        img: '28.png',
        type: 6,
        fields: [
            { type: 'BankName', nameEn: 'Bank Name', nameEs: 'Nombre del banco', nameBn: 'ব্যাংকের নাম', nameId: 'Nama Bank' },
            { type: 'ImageUpload', nameEn: 'Image Upload', nameEs: 'Subir imagen', nameBn: 'ছবি আপলোড', nameId: 'Unggah Gambar' },
            { type: 'TextContent', nameEn: 'Text Content', nameEs: 'Contenido de texto', nameBn: 'পাঠ্য বিষয়বস্তু', nameId: 'Konten Teks' }
        ]
    }
]
